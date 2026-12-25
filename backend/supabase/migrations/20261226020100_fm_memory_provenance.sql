begin;
set local lock_timeout = '2s';

alter table public.fm_memories
  add column source text not null default 'call'
    check (source in ('call','mcp','paste','share','answer','introduction','manual','observed')),
  add column basis text not null default 'said' check (basis in ('said','inferred','observed')),
  add column confidence smallint not null default 0 check (confidence between 0 and 100),
  add column confirmed_at timestamptz,
  add column last_used_at timestamptz,
  add column superseded_at timestamptz,
  add column superseded_by uuid,
  add unique (user_id, id),
  add foreign key (user_id, superseded_by) references public.fm_memories(user_id, id)
    on delete set null (superseded_by),
  add check (superseded_by is null or (superseded_by <> id and superseded_at is not null));

update public.fm_memories set confirmed_at = created_at;
alter table public.fm_memories alter column confirmed_at set default now();

create policy fm_memories_active on public.fm_memories as restrictive for select to authenticated
  using (superseded_at is null and superseded_by is null);
create index fm_memories_replacement on public.fm_memories(user_id, superseded_by) where superseded_by is not null;

create function public.fm_use_memories(p_ids uuid[]) returns void
language sql security invoker set search_path = '' as $$
  update public.fm_memories set last_used_at = clock_timestamp()
  where user_id = (select auth.uid()) and id = any(p_ids) and superseded_at is null and superseded_by is null
    and (last_used_at is null or last_used_at <= statement_timestamp() - interval '24 hours')
    and (kind = 'long' or expires_at > now())
$$;
revoke all on function public.fm_use_memories(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.fm_use_memories(uuid[]) to authenticated;

create or replace function fm_private.queue_memory_embedding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.id, old.user_id, old.kind, old.body, old.context_kind, old.context,
      old.confirmed_at, old.superseded_by, old.superseded_at)
    is not distinct from (new.id, new.user_id, new.kind, new.body, new.context_kind, new.context,
      new.confirmed_at, new.superseded_by, new.superseded_at)
    then return null; end if;
  if tg_op <> 'INSERT' then
    delete from fm_private.embedding_jobs where kind = 'memory' and item_id = old.id;
    delete from public.fm_memory_embeddings where memory_id = old.id;
  end if;
  if tg_op <> 'DELETE' and new.kind = 'long' and new.confirmed_at is not null
      and new.superseded_by is null and new.superseded_at is null
      and coalesce(new.context_kind, 'fact') in ('way','fact') then
    insert into fm_private.embedding_jobs(kind, item_id, user_id) values ('memory', new.id, new.user_id);
  end if;
  return null;
end $$;

delete from fm_private.embedding_jobs j using public.fm_memories m
  where j.kind = 'memory' and m.id = j.item_id and m.context_kind in ('place','time');
delete from public.fm_memory_embeddings e using public.fm_memories m
  where m.id = e.memory_id and m.context_kind in ('place','time');

insert into fm_private.embedding_jobs(kind, item_id, user_id)
  select 'memory', m.id, m.user_id from public.fm_memories m
  where m.kind = 'long' and m.confirmed_at is not null and m.superseded_at is null and m.superseded_by is null
    and coalesce(m.context_kind, 'fact') in ('way','fact')
    and not exists (select from public.fm_memory_embeddings e where e.memory_id = m.id and e.model = 'sarashina3-embedding')
  on conflict do nothing;

insert into fm_private.embedding_jobs(kind, item_id, user_id)
  select 'task', t.id, t.user_id from public.fm_tasks t
  where t.status in ('open','inbox') and t.completed_at is null
    and not exists (select from public.fm_task_embeddings e where e.task_id = t.id)
  on conflict do nothing;

create function public.fm_reserve_mcp_embeddings(p_token_hash text, p_count int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  reserved int := public.fm_reserve_query_embeddings(u, p_count);
begin
  if reserved < 1 then return null; end if;
  return (select jsonb_build_object('count', reserved, 'display_name', display_name)
    from public.fm_profiles where user_id = u and ai_consent_version = 'ai-v2' and ai_consent_at is not null);
end $$;

revoke all on function public.fm_reserve_mcp_embeddings(text,int) from public, anon, authenticated;
grant execute on function public.fm_reserve_mcp_embeddings(text,int) to service_role;

create or replace function public.fm_claim_embedding(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; token uuid := gen_random_uuid();
begin
  select j.kind, j.item_id, p.ai_consent_version, p.ai_consent_at, p.display_name, m.body,
    coalesce(m.context_kind, 'fact') context_kind, m.confirmed_at, m.superseded_by, m.superseded_at, t.title,
    case when char_length(t.goal) <= 200 then t.goal end as goal into job
    from fm_private.embedding_jobs j join public.fm_profiles p on p.user_id = j.user_id
    left join public.fm_memories m on j.kind = 'memory' and m.id = j.item_id and m.user_id = j.user_id and m.kind = 'long'
      and m.confirmed_at is not null and m.superseded_at is null and m.superseded_by is null
      and coalesce(m.context_kind, 'fact') in ('way','fact')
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

create or replace function public.fm_related_task_memories(
  p_task_ids uuid[], p_query_hashes text[], p_model text, p_limit int, p_kinds text[] default null
)
returns setof public.fm_memories language sql stable security invoker set search_path = '' as $$
  with me as materialized (
    select user_id from public.fm_profiles where user_id = (select auth.uid())
      and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
      and ai_consent_version = 'ai-v2' and ai_consent_at is not null
  ), eligible as (
    select m.id, m.user_id, m.created_at, m.confirmed_at,
      (m.basis = 'inferred' and m.confirmed_at is null and m.created_at < now() - interval '90 days') stale,
      array_position(p_kinds, coalesce(m.context_kind, 'fact')) priority
    from public.fm_memories m join me on m.user_id = me.user_id
    where m.kind = 'long' and m.superseded_at is null and m.superseded_by is null and coalesce(m.context_kind, 'fact') in ('way','fact')
      and (p_kinds is null or coalesce(m.context_kind, 'fact') = any(p_kinds))
  ), embedded as not materialized (
    select e.memory_id, e.user_id, e.embedding, m.stale from public.fm_memory_embeddings e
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
      order by e.stale, distance, e.memory_id limit 16
    ) v
    union all
    select m.id, row_number() over (order by m.stale, m.priority, coalesce(m.confirmed_at, m.created_at) desc, m.created_at desc, m.id), 17
    from eligible m where not exists (select from queries where ord > 8) and exists (
      select from tasks t where t.embedding is null or not exists (
        select from embedded e where e.user_id = t.user_id
      )
    )
  ), best as (
    select distinct on (memory_id) memory_id, position, ord from matches
    order by memory_id, position, ord
  )
  select m.* from best b join public.fm_memories m on m.id = b.memory_id join me on me.user_id = m.user_id
  join eligible e on e.id = b.memory_id
  order by e.stale, b.position, b.ord, b.memory_id
  limit least(16, greatest(p_limit, 0))
$$;

create or replace function public.fm_memory_search_status(p_model text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with me as (
    select auth.uid() as id where not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
  ), memories as (
    select count(*) as total, count(*) filter (where m.confirmed_at is not null and coalesce(m.context_kind, 'fact') in ('way','fact')) as semantic,
      count(e.memory_id) as embedded, max(e.updated_at) as latest
    from public.fm_memories m join me on m.user_id = me.id
    left join public.fm_memory_embeddings e on e.memory_id = m.id and e.user_id = me.id and e.model = p_model
    where m.kind = 'long' and m.superseded_at is null and m.superseded_by is null
  ), tasks as (
    select t.id, e.updated_at, e.ranked_at, count(l.memory_id) as links
    from public.fm_tasks t join me on t.user_id = me.id
    left join public.fm_task_embeddings e on e.task_id = t.id and e.user_id = me.id and e.model = p_model
    left join public.fm_task_memory_links l on l.task_id = e.task_id and l.user_id = me.id
    where t.status in ('open','inbox') and t.completed_at is null
    group by t.id, e.updated_at, e.ranked_at
  )
  select jsonb_build_object(
    'memoryCount', (select total from memories), 'semanticMemoryCount', (select semantic from memories),
    'embeddedMemoryCount', (select embedded from memories),
    'taskCount', count(*), 'embeddedTaskCount', count(updated_at),
    'lastEmbeddedAt', greatest(max(updated_at), (select latest from memories)), 'lastCalculatedAt', max(ranked_at),
    'tasks', coalesce(jsonb_agg(jsonb_build_object('taskId', id, 'linkCount', links,
      'lastCalculatedAt', ranked_at) order by id), '[]'::jsonb)
  ) from tasks
$$;

commit;
