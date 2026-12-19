begin;

-- 本人とモデルで絞った全件でコサイン距離を比較する。更新時刻は同じ ID の差し替えを検出するため。
create function fm_private.memory_candidates(p_user_id uuid, p_model text, p_query extensions.vector)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'body', m.body, 'context_kind', coalesce(m.context_kind, 'fact'), 'revision', c.updated_at
  ) order by c.distance, c.memory_id), '[]'::jsonb)
  from (
    select e.memory_id, e.updated_at, e.embedding operator(extensions.<=>) p_query as distance
    from public.fm_memory_embeddings e where e.user_id = p_user_id and e.model = p_model
    order by distance, e.memory_id limit 12
  ) c join public.fm_memories m on m.id = c.memory_id and m.user_id = p_user_id and m.kind = 'long'
$$;

create function public.fm_claim_memory_rank(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; candidates jsonb; token uuid := gen_random_uuid();
begin
  select e.*, t.title, t.goal, p.ai_consent_version, p.ai_consent_at into job
    from public.fm_task_embeddings e join public.fm_tasks t on t.id = e.task_id and t.user_id = e.user_id
    join public.fm_profiles p on p.user_id = e.user_id
    where e.rank_due_at <= now() and (p_user_id is null or p_user_id = e.user_id)
      and (p_task_id is null or p_task_id = e.task_id) and t.status in ('open','inbox') and t.completed_at is null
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
  return jsonb_build_object('ticket', token, 'title', job.title, 'goal', job.goal,
    'ai_consent_version', job.ai_consent_version, 'ai_consent_at', job.ai_consent_at, 'candidates', candidates);
end $$;

-- 採点結果は候補順の点数だけを受け取る。モデルには ID を渡さず、リンクの所属と順番を DB で確定する。
create function public.fm_finish_memory_rank(p_ticket uuid, p_scores int[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare job public.fm_task_embeddings; candidates jsonb;
begin
  select * into job from public.fm_task_embeddings where rank_ticket = p_ticket;
  if not found then return false; end if;
  perform from public.fm_profiles where user_id = job.user_id and ai_consent_version = 'ai-v2'
    and ai_consent_at is not null for share;
  if not found then return false; end if;
  perform from public.fm_memory_embeddings where user_id = job.user_id and model = job.model
    order by memory_id for key share;
  select * into job from public.fm_task_embeddings where rank_ticket = p_ticket for update;
  if not found then return false; end if;
  candidates := fm_private.memory_candidates(job.user_id, job.model, job.embedding);
  if p_scores is null or array_ndims(p_scores) is distinct from 1 or array_lower(p_scores,1) <> 1
    or cardinality(p_scores) <> jsonb_array_length(candidates)
    or exists (select from unnest(p_scores) score where score is null or score not between 0 and 100)
    then return false; end if;
  delete from public.fm_task_memory_links where task_id = job.task_id;
  insert into public.fm_task_memory_links(user_id, task_id, memory_id, position, score)
    select job.user_id, job.task_id, (item->>'id')::uuid,
      row_number() over (order by p_scores[i] desc, i), p_scores[i]
    from jsonb_array_elements(candidates) with ordinality as c(item, i)
    where p_scores[i] > 0 order by p_scores[i] desc, i limit 5;
  update public.fm_task_embeddings set rank_due_at = null, rank_ticket = null, ranked_at = clock_timestamp(),
    candidate_hash = sha256(convert_to(candidates::text, 'UTF8')) where task_id = job.task_id;
  return true;
end $$;
revoke all on function fm_private.memory_candidates(uuid,text,extensions.vector),
  public.fm_claim_memory_rank(uuid,uuid), public.fm_finish_memory_rank(uuid,int[])
  from public, anon, authenticated, service_role;
grant execute on function public.fm_claim_memory_rank(uuid,uuid), public.fm_finish_memory_rank(uuid,int[]) to service_role;

commit;
