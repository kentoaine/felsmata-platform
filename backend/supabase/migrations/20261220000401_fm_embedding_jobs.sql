begin;

-- 保存後、定期実行、予定名、MCP の提案で同じ送信枠を使う。分の境界をまたぐ直近60秒も数える。
create table fm_private.embedding_requests (reserved_at timestamptz not null, slots int not null);
alter table fm_private.embedding_requests enable row level security;
revoke all on fm_private.embedding_requests from public, anon, authenticated, service_role;

create function fm_private.invalidate_memory_claims() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.ai_consent_version, old.ai_consent_at)
    is not distinct from (new.ai_consent_version, new.ai_consent_at) then return null; end if;
  update fm_private.embedding_jobs set ticket = null, ready_at = now()
    where user_id = old.user_id and ticket is not null;
  update public.fm_task_embeddings set rank_ticket = null, rank_due_at = now()
    where user_id = old.user_id and rank_ticket is not null;
  return null;
end $$;
create trigger fm_invalidate_memory_claims after update of ai_consent_version, ai_consent_at or delete
  on public.fm_profiles for each row execute function fm_private.invalidate_memory_claims();
revoke all on function fm_private.invalidate_memory_claims() from public, anon, authenticated, service_role;

create function fm_private.reserve_embeddings(p_count int) returns int
language plpgsql set search_path = '' as $$
declare stamp timestamptz; available int;
begin
  perform pg_advisory_xact_lock(hashtext('fm_private.embedding_requests'));
  stamp := clock_timestamp();
  delete from fm_private.embedding_requests where reserved_at <= stamp - interval '60 seconds';
  select least(p_count, 60 - coalesce(sum(slots), 0)) into available from fm_private.embedding_requests;
  if available <= 0 then return 0; end if;
  insert into fm_private.embedding_requests values (stamp, available);
  return available;
end $$;

create function public.fm_reserve_query_embeddings(p_user_id uuid, p_count int, p_token_hash text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare u uuid := p_user_id;
begin
  if (p_user_id is null) = (p_token_hash is null) or p_count is null or p_count not between 1 and 8 then return 0; end if;
  if p_token_hash is not null then u := (fm_private.mcp_grant(p_token_hash)).user_id; end if;
  perform from public.fm_profiles where user_id = u and ai_consent_version = 'ai-v2' and ai_consent_at is not null for share;
  if not found then return 0; end if;
  return fm_private.reserve_embeddings(p_count);
end $$;

-- 定期実行は古い順、保存直後は本人の新しい分を優先。MCP からは作成済みのタスク ID で絞る。
create function public.fm_claim_embedding(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; token uuid := gen_random_uuid();
begin
  select j.kind, j.item_id, p.ai_consent_version, p.ai_consent_at, m.body, t.title,
    case when char_length(t.goal) <= 200 then t.goal end as goal into job
    from fm_private.embedding_jobs j join public.fm_profiles p on p.user_id = j.user_id
    left join public.fm_memories m on j.kind = 'memory' and m.id = j.item_id and m.user_id = j.user_id and m.kind = 'long'
    left join public.fm_tasks t on j.kind = 'task' and t.id = j.item_id and t.user_id = j.user_id
      and t.status in ('open','inbox') and t.completed_at is null
    where j.ready_at <= now() and (p_user_id is null or j.user_id = p_user_id)
      and (p_task_id is null or t.id = p_task_id) and (m.id is not null or t.id is not null)
      and p.ai_consent_version = 'ai-v2' and p.ai_consent_at is not null
    order by case when p_user_id is not null then j.ready_at end desc, j.ready_at, j.kind, j.item_id
    limit 1 for update of j skip locked for share of p skip locked;
  if not found then return null; end if;
  if fm_private.reserve_embeddings(1) = 0 then return null; end if;
  update fm_private.embedding_jobs set ticket = token, ready_at = now() + interval '2 minutes'
    where kind = job.kind and item_id = job.item_id;
  return (to_jsonb(job) - 'item_id') || jsonb_build_object('ticket', token);
end $$;

-- 送信対象外の文は null で完了する。文が変わればトリガーが新しい仕事を作る。
create function public.fm_finish_embedding(p_ticket uuid, p_model text, p_embedding extensions.vector)
returns boolean language plpgsql security definer set search_path = '' as $$
declare job fm_private.embedding_jobs;
begin
  select * into job from fm_private.embedding_jobs where ticket = p_ticket;
  if not found then return false; end if;
  if job.kind = 'memory' then
    perform from public.fm_memories where id = job.item_id and user_id = job.user_id and kind = 'long' for share;
  else
    perform from public.fm_tasks where id = job.item_id and user_id = job.user_id
      and status in ('open','inbox') and completed_at is null for share;
  end if;
  if not found then return false; end if;
  perform from public.fm_profiles where user_id = job.user_id and ai_consent_version = 'ai-v2'
    and ai_consent_at is not null for no key update;
  if not found then return false; end if;
  delete from fm_private.embedding_jobs where ticket = p_ticket;
  if not found then return false; end if;
  if p_embedding is null then return true; end if;
  if job.kind = 'memory' then
    insert into public.fm_memory_embeddings(memory_id, user_id, model, embedding)
      values (job.item_id, job.user_id, p_model, p_embedding)
      on conflict (memory_id) do update set model = excluded.model, embedding = excluded.embedding, updated_at = clock_timestamp();
  else
    insert into public.fm_task_embeddings(task_id, user_id, model, embedding)
      values (job.item_id, job.user_id, p_model, p_embedding);
  end if;
  return true;
end $$;

revoke all on function fm_private.reserve_embeddings(int), public.fm_reserve_query_embeddings(uuid,int,text),
  public.fm_claim_embedding(uuid,uuid), public.fm_finish_embedding(uuid,text,extensions.vector)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_reserve_query_embeddings(uuid,int,text), public.fm_claim_embedding(uuid,uuid),
  public.fm_finish_embedding(uuid,text,extensions.vector) to service_role;

commit;
