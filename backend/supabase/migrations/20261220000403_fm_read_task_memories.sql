begin;

-- 結び付けがないタスクだけをその場で比較する。複数件では各タスクの1位、2位…の順で重複を除く。
create function public.fm_related_task_memories(
  p_task_ids uuid[], p_query_hashes text[], p_model text, p_limit int, p_kinds text[] default null
)
returns setof public.fm_memories language sql stable security invoker set search_path = '' as $$
  with me as materialized (
    select user_id from public.fm_profiles where user_id = (select auth.uid())
      and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
      and ai_consent_version = 'ai-v2' and ai_consent_at is not null
  ), eligible as (
    select m.id, m.user_id, m.created_at, array_position(p_kinds, coalesce(m.context_kind, 'fact')) priority
    from public.fm_memories m join me on m.user_id = me.user_id
    where m.kind = 'long' and (p_kinds is null or coalesce(m.context_kind, 'fact') = any(p_kinds))
  ), embedded as not materialized (
    select e.memory_id, e.user_id, e.embedding from public.fm_memory_embeddings e
    join eligible m on m.id = e.memory_id and m.user_id = e.user_id where e.model = p_model
  ), tasks as materialized (
    select t.id, t.user_id, r.ord, e.embedding from unnest(p_task_ids[1:8]) with ordinality as r(id,ord)
    join public.fm_tasks t on t.id = r.id join me on t.user_id = me.user_id
    left join public.fm_task_embeddings e on e.task_id = t.id and e.user_id = t.user_id and e.model = p_model
    where t.status in ('open','inbox') and t.completed_at is null
  ), linked as materialized (
    select l.memory_id, l.position, t.ord from tasks t
    join public.fm_task_memory_links l on l.task_id = t.id and l.user_id = t.user_id
    join embedded e on e.memory_id = l.memory_id and e.user_id = t.user_id
    where t.embedding is not null
  ), queries as (
    select t.user_id, t.ord, t.embedding from tasks t where t.embedding is not null
      and not exists (select from linked l where l.ord = t.ord)
    union all
    select q.user_id, r.ord + 8, q.embedding from unnest(p_query_hashes[1:8]) with ordinality as r(hash,ord)
    join public.fm_query_embeddings q on q.text_hash = r.hash and q.model = p_model join me on q.user_id = me.user_id
  ), matches as (
    select * from linked
    union all
    select v.memory_id, row_number() over (partition by q.ord order by v.distance, v.memory_id), q.ord
    from queries q cross join lateral (
      select e.memory_id, e.embedding operator(extensions.<=>) q.embedding as distance
      from embedded e where e.user_id = q.user_id
      order by distance, e.memory_id limit 16
    ) v
    union all
    select m.id, row_number() over (order by m.priority, m.created_at desc, m.id), 17
    from eligible m where exists (
      select from tasks t where t.embedding is null or not exists (
        select from embedded e where e.user_id = t.user_id
      )
    )
  ), best as (
    select distinct on (memory_id) memory_id, position, ord from matches
    order by memory_id, position, ord
  )
  select m.* from best b join public.fm_memories m on m.id = b.memory_id join me on me.user_id = m.user_id
  where m.kind = 'long' order by b.position, b.ord
  limit least(16, greatest(p_limit, 0))
$$;

create function public.fm_memory_search_status(p_model text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (
    select auth.uid() as id where not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
  ), memories as (
    select count(*) as total, count(e.memory_id) as embedded, max(e.updated_at) as latest
    from public.fm_memories m join me on m.user_id = me.id
    left join public.fm_memory_embeddings e on e.memory_id = m.id and e.user_id = me.id and e.model = p_model
    where m.kind = 'long'
  ), tasks as (
    select t.id, e.updated_at, e.ranked_at, count(l.memory_id) as links
    from public.fm_tasks t join me on t.user_id = me.id
    left join public.fm_task_embeddings e on e.task_id = t.id and e.user_id = me.id and e.model = p_model
    left join public.fm_task_memory_links l on l.task_id = e.task_id and l.user_id = me.id
    where t.status in ('open','inbox') and t.completed_at is null
    group by t.id, e.updated_at, e.ranked_at
  )
  select jsonb_build_object(
    'memoryCount', (select total from memories), 'embeddedMemoryCount', (select embedded from memories),
    'taskCount', count(*), 'embeddedTaskCount', count(updated_at),
    'lastEmbeddedAt', greatest(max(updated_at), (select latest from memories)), 'lastCalculatedAt', max(ranked_at),
    'tasks', coalesce(jsonb_agg(jsonb_build_object('taskId', id, 'linkCount', links,
      'lastCalculatedAt', ranked_at) order by id), '[]'::jsonb)
  ) from tasks
$$;

revoke all on function public.fm_related_task_memories(uuid[],text[],text,int,text[]), public.fm_memory_search_status(text)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_related_task_memories(uuid[],text[],text,int,text[]), public.fm_memory_search_status(text)
  to authenticated;

commit;
