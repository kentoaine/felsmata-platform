begin;
set local lock_timeout = '2s';

delete from fm_private.embedding_jobs j using public.fm_tasks t
  where j.kind = 'task' and j.item_id = t.id and t.status = 'inbox';
delete from public.fm_task_embeddings e using public.fm_tasks t
  where e.task_id = t.id and t.status = 'inbox';

create or replace function fm_private.queue_task_embedding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.id, old.user_id, old.title, old.goal, old.status = 'open' and old.completed_at is null)
    is not distinct from (new.id, new.user_id, new.title, new.goal, new.status = 'open' and new.completed_at is null)
    then return null; end if;
  if tg_op <> 'INSERT' then
    delete from fm_private.embedding_jobs where kind = 'task' and item_id = old.id;
    delete from public.fm_task_embeddings where task_id = old.id;
  end if;
  if tg_op <> 'DELETE' and new.status = 'open' and new.completed_at is null then
    insert into fm_private.embedding_jobs(kind, item_id, user_id) values ('task', new.id, new.user_id);
  end if;
  return null;
end $$;

create or replace function public.fm_finish_embedding(p_ticket uuid, p_model text, p_embedding extensions.vector)
returns boolean language plpgsql security definer set search_path = '' as $$
declare job fm_private.embedding_jobs;
begin
  select * into job from fm_private.embedding_jobs where ticket = p_ticket;
  if not found then return false; end if;
  if job.kind = 'memory' then
    perform from public.fm_memories where id = job.item_id and user_id = job.user_id and kind = 'long'
      and confirmed_at is not null and superseded_at is null and superseded_by is null
      and coalesce(context_kind, 'fact') in ('way','fact') for share;
  else
    perform from public.fm_tasks where id = job.item_id and user_id = job.user_id
      and status = 'open' and completed_at is null for share;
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

create or replace function fm_private.memory_candidates(p_user_id uuid, p_model text, p_query extensions.vector)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'body', m.body, 'context_kind', coalesce(m.context_kind, 'fact'), 'revision', c.updated_at
  ) order by c.distance, c.memory_id), '[]'::jsonb)
  from (
    select e.memory_id, e.updated_at, e.embedding operator(extensions.<=>) p_query as distance
    from public.fm_memory_embeddings e where e.user_id = p_user_id and e.model = p_model
    order by distance, e.memory_id limit 12
  ) c join public.fm_memories m on m.id = c.memory_id and m.user_id = p_user_id and m.kind = 'long'
    and m.confirmed_at is not null and m.superseded_at is null and m.superseded_by is null
    and coalesce(m.context_kind, 'fact') in ('way','fact')
$$;

create or replace function public.fm_claim_memory_rank(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; candidates jsonb; token uuid := gen_random_uuid();
begin
  select e.*, t.title, t.goal, t.status task_status, p.ai_consent_version, p.ai_consent_at into job
    from public.fm_task_embeddings e join public.fm_tasks t on t.id = e.task_id and t.user_id = e.user_id
    join public.fm_profiles p on p.user_id = e.user_id
    where e.rank_due_at <= now() and (p_user_id is null or p_user_id = e.user_id)
      and (p_task_id is null or p_task_id = e.task_id) and t.status = 'open' and t.completed_at is null
      and p.ai_consent_version = 'ai-v2' and p.ai_consent_at is not null
      and not exists (select from fm_private.embedding_jobs j
        where j.user_id = e.user_id and j.kind = 'memory' and j.ready_at <= now())
    order by e.rank_due_at, e.task_id limit 1 for update of e skip locked for share of p skip locked;
  if not found then return null; end if;
  candidates := fm_private.memory_candidates(job.user_id, job.model, job.embedding);
  if candidates = '[]' or job.candidate_hash = sha256(convert_to(candidates::text, 'UTF8')) then
    update public.fm_task_embeddings set rank_due_at = null, rank_ticket = null where task_id = job.task_id;
    return jsonb_build_object('unchanged', true);
  end if;
  update public.fm_task_embeddings set rank_due_at = now() + interval '2 minutes', rank_ticket = token
    where task_id = job.task_id;
  return jsonb_build_object('ticket', token, 'title', job.title, 'goal', job.goal, 'task_status', job.task_status,
    'ai_consent_version', job.ai_consent_version, 'ai_consent_at', job.ai_consent_at, 'candidates', candidates);
end $$;

commit;
