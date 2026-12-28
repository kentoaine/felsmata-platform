begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_calls add column summary_from_approval boolean not null default false;
alter table public.fm_tasks add column no_deadline_confirmed boolean not null default false;

create function fm_private.clear_no_deadline() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.no_deadline_confirmed := false;
  return new;
end
$$;
revoke all on function fm_private.clear_no_deadline() from public, anon, authenticated;

create trigger fm_clear_no_deadline before insert or update of due_at, no_deadline_confirmed on public.fm_tasks
  for each row when (new.due_at is not null and new.no_deadline_confirmed)
  execute function fm_private.clear_no_deadline();

create function fm_private.review_no_deadline() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid := case when new.item_group = 'task' then new.id else (new.detail->>'taskId')::uuid end;
begin
  if old.detail is distinct from new.detail or old.call_id <> new.call_id or old.item_group <> new.item_group
    or new.item_group not in ('plan','task') or new.detail->>'dueAt' is not null or new.detail->>'intake' = 'drop'
    or not (new.detail->'noDeadline' ? 'previousDueAt')
    or not exists (select from public.fm_calls where id = new.call_id and user_id = auth.uid()) then
    raise sqlstate 'PT409' using message = 'review changed';
  end if;
  update public.fm_tasks set due_at = null, no_deadline_confirmed = true
    where id = task and user_id = auth.uid() and status in ('open','inbox')
      and due_at is not distinct from (new.detail #>> '{noDeadline,previousDueAt}')::timestamptz;
  if not found then raise sqlstate 'PT409' using message = 'deadline changed'; end if;
  return null;
end
$$;
revoke all on function fm_private.review_no_deadline() from public, anon, authenticated;

create trigger fm_review_no_deadline after update of accepted on public.fm_call_items
  for each row when (new.accepted and old.accepted is distinct from true and new.detail ? 'noDeadline')
  execute function fm_private.review_no_deadline();

alter policy fm_query_embeddings_own on public.fm_query_embeddings with check (
  user_id = (select auth.uid()) and exists (
    select from public.fm_profiles p where p.user_id = (select auth.uid())
      and p.ai_consent_version in ('ai-v2','ai-v3') and p.ai_consent_at is not null
  )
);

create or replace function public.fm_reserve_query_embeddings(p_user_id uuid, p_count int, p_token_hash text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare u uuid := p_user_id;
begin
  if (p_user_id is null) = (p_token_hash is null) or p_count is null or p_count not between 1 and 8 then return 0; end if;
  if p_token_hash is not null then u := (fm_private.mcp_grant(p_token_hash)).user_id; end if;
  perform from public.fm_profiles where user_id = u and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null for share;
  if not found then return 0; end if;
  return fm_private.reserve_embeddings(p_count);
end $$;

create or replace function public.fm_reserve_mcp_embeddings(p_token_hash text, p_count int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  reserved int := public.fm_reserve_query_embeddings(u, p_count);
begin
  if reserved < 1 then return null; end if;
  return (select jsonb_build_object('count', reserved, 'display_name', display_name)
    from public.fm_profiles where user_id = u and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null);
end $$;

create or replace function public.fm_claim_embedding(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; token uuid := gen_random_uuid();
begin
  select j.kind, j.item_id, p.ai_consent_version, p.ai_consent_at, p.display_name, m.body,
    coalesce(m.context_kind, 'fact') context_kind, m.confirmed_at, m.superseded_by, m.superseded_at, t.title,
    t.status task_status, case when char_length(t.goal) <= 200 then t.goal end as goal into job
    from fm_private.embedding_jobs j join public.fm_profiles p on p.user_id = j.user_id
    left join public.fm_memories m on j.kind = 'memory' and m.id = j.item_id and m.user_id = j.user_id and m.kind = 'long'
      and m.confirmed_at is not null and m.superseded_at is null and m.superseded_by is null
      and coalesce(m.context_kind, 'fact') in ('way','fact')
    left join public.fm_tasks t on j.kind = 'task' and t.id = j.item_id and t.user_id = j.user_id
      and t.status = 'open' and t.completed_at is null
    where j.ready_at <= now() and (p_user_id is null or j.user_id = p_user_id)
      and (p_task_id is null or t.id = p_task_id) and (m.id is not null or t.id is not null)
      and p.ai_consent_version in ('ai-v2','ai-v3') and p.ai_consent_at is not null
    order by case when p_user_id is not null then j.ready_at end desc, j.ready_at, j.kind, j.item_id
    limit 1 for update of j skip locked for share of p skip locked;
  if not found then return null; end if;
  if fm_private.reserve_embeddings(1) = 0 then return null; end if;
  update fm_private.embedding_jobs set ticket = token, ready_at = now() + interval '2 minutes'
    where kind = job.kind and item_id = job.item_id;
  return (to_jsonb(job) - 'item_id') || jsonb_build_object('ticket', token);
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
  perform from public.fm_profiles where user_id = job.user_id and ai_consent_version in ('ai-v2','ai-v3')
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

create or replace function public.fm_claim_memory_rank(p_user_id uuid, p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job record; candidates jsonb; token uuid := gen_random_uuid();
begin
  select e.*, t.title, t.goal, t.status task_status, p.ai_consent_version, p.ai_consent_at into job
    from public.fm_task_embeddings e join public.fm_tasks t on t.id = e.task_id and t.user_id = e.user_id
    join public.fm_profiles p on p.user_id = e.user_id
    where e.rank_due_at <= now() and (p_user_id is null or p_user_id = e.user_id)
      and (p_task_id is null or p_task_id = e.task_id) and t.status = 'open' and t.completed_at is null
      and p.ai_consent_version in ('ai-v2','ai-v3') and p.ai_consent_at is not null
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

create or replace function public.fm_finish_memory_rank(p_ticket uuid, p_scores int[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare job public.fm_task_embeddings; candidates jsonb;
begin
  select * into job from public.fm_task_embeddings where rank_ticket = p_ticket;
  if not found then return false; end if;
  perform from public.fm_profiles where user_id = job.user_id and ai_consent_version in ('ai-v2','ai-v3')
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

create or replace function public.fm_related_task_memories(
  p_task_ids uuid[], p_query_hashes text[], p_model text, p_limit int, p_kinds text[] default null
)
returns setof public.fm_memories language sql stable security invoker set search_path = '' as $$
  with me as materialized (
    select user_id from public.fm_profiles where user_id = (select auth.uid())
      and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
      and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null
  ), eligible as (
    select m.id, m.user_id, m.created_at, m.confirmed_at,
      array_position(p_kinds, coalesce(m.context_kind, 'fact')) priority
    from public.fm_memories m join me on m.user_id = me.user_id
    where m.kind = 'long' and m.confirmed_at is not null and m.superseded_at is null and m.superseded_by is null
      and coalesce(m.context_kind, 'fact') in ('way','fact')
      and (p_kinds is null or coalesce(m.context_kind, 'fact') = any(p_kinds))
  ), embedded as not materialized (
    select e.memory_id, e.user_id, e.embedding from public.fm_memory_embeddings e
    join eligible m on m.id = e.memory_id and m.user_id = e.user_id where e.model = p_model
  ), tasks as materialized (
    select t.id, t.user_id, r.ord, e.embedding from unnest(p_task_ids[1:8]) with ordinality as r(id,ord)
    join public.fm_tasks t on t.id = r.id join me on t.user_id = me.user_id
    left join public.fm_task_embeddings e on e.task_id = t.id and e.user_id = t.user_id and e.model = p_model
    where t.status = 'open' and t.completed_at is null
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
    select m.id, row_number() over (order by m.priority, m.confirmed_at desc, m.created_at desc, m.id), 17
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
  order by b.position, b.ord, b.memory_id
  limit least(16, greatest(p_limit, 0))
$$;

create or replace function public.fm_mcp_intake_memories(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true or not exists (
    select from public.fm_profiles p where p.user_id = g.user_id and p.ai_consent_version in ('ai-v2','ai-v3') and p.ai_consent_at is not null
  ) then return null; end if;
  return jsonb_build_object(
    'memories', coalesce((select jsonb_agg(m) from (
      select id, kind, body, context_kind, context, confirmed_at, created_at, expires_at
      from public.fm_memories where user_id = g.user_id and kind = 'long' and confirmed_at is not null
        and superseded_at is null and superseded_by is null order by confirmed_at desc, id limit 500
    ) m), '[]'::jsonb),
    'schedules', coalesce((select jsonb_agg(c) from (
      select id, kind, statement, structured from public.fm_context_items
      where user_id = g.user_id and kind in ('routine','commitment') and status = 'accepted'
        and superseded_at is null and structured is not null and (expires_at is null or expires_at > now())
      order by created_at desc, id limit 200
    ) c), '[]'::jsonb)
  );
end $$;

create or replace function public.fm_mcp_proposal_context(p_token_hash text, p_model text, p_titles text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  consent timestamptz;
  consent_version text;
begin
  if p_model is distinct from 'sarashina3-embedding' or coalesce(cardinality(p_titles), 0) not between 1 and 10
    or exists (select from unnest(p_titles) title where not fm_private.mcp_text_ok(title, 120)) then return null; end if;
  select ai_consent_version, ai_consent_at into consent_version, consent from public.fm_profiles
    where user_id = u and ai_consent_version in ('ai-v2','ai-v3');
  if consent is null or (select count(*) from fm_private.mcp_writes where user_id = u
    and action = 'inbox' and written_at > now() - interval '24 hours') >= 20 then return null; end if;
  return (
    with active as (
      select t.title, fm_private.task_query_hash(t.title) h, max(t.updated_at) changed
      from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and fm_private.mcp_material_ok(t.title, 120)
      group by t.title
    ), cached as materialized (
      select text_hash from fm_private.mcp_title_sources(u, p_model)
    ), ready as (
      select a.title, a.h, a.changed, q.text_hash is not null as hit
      from active a left join cached q on q.text_hash = a.h
    ), missing as (
      select title, h from ready where not hit
      order by (select max(fm_private.mcp_overlap(fm_private.mcp_title_key(ready.title), fm_private.mcp_title_key(p)))
                from unnest(p_titles) p) desc, changed desc, h limit 16
    ), titles as (
      select title, h from missing
      union all
      (select title, h from ready where hit order by changed desc, h limit 118 - (select count(*) from missing))
    )
    select jsonb_build_object('ai_consent_version', consent_version, 'ai_consent_at', consent,
      'titles', array(select title from titles),
      'cached', coalesce((select jsonb_agg(jsonb_build_object('text_hash', e.text_hash))
        from cached e where e.text_hash in (
          select h from titles union all select fm_private.task_query_hash(title) from unnest(p_titles) title
        )), '[]'::jsonb))
  );
end
$$;

create or replace function fm_private.mcp_cache_queries(u uuid, candidates jsonb, queries jsonb) returns text[]
language plpgsql security invoker set search_path = '' as $$
declare
  hashes text[];
  model_name text := queries->>'model';
begin
  if model_name is distinct from 'sarashina3-embedding' then return '{}'; end if;
  perform from public.fm_profiles where user_id = u and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null for share;
  if not found then return '{}'; end if;
  select array_agg(distinct h) into hashes from jsonb_array_elements_text(queries->'hashes') h
    where h in (select fm_private.task_query_hash(t.title) from public.fm_tasks t
                  where t.user_id = u and t.status in ('open', 'inbox') and fm_private.mcp_material_ok(t.title, 120)
                union all select fm_private.task_query_hash(c->>'title') from jsonb_array_elements(candidates) c
                  where fm_private.mcp_material_ok(c->>'title', 120));
  if cardinality(hashes) > 128 then raise invalid_parameter_value; end if;
  update public.fm_query_embeddings set used_at = clock_timestamp()
    where user_id = u and model = model_name and text_hash = any(hashes);
  insert into public.fm_query_embeddings(user_id, model, text_hash, embedding, used_at)
    select u, model_name, q.text_hash, q.embedding::extensions.vector(1536), clock_timestamp()
    from jsonb_to_recordset(queries->'values') as q(text_hash text, embedding real[])
    where q.text_hash = any(hashes) and cardinality(q.embedding) = 1536
      and abs((select sum(x::float8 * x) from unnest(q.embedding) x) - 1) < 0.0001
    on conflict (user_id, text_hash, model) do nothing;
  return hashes;
end
$$;

create or replace function public.fm_mcp_schedule(p_token_hash text, p_days int default 7, p_updated_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  u uuid := g.user_id;
  today date := fm_private.group_plan_day(now());
  cursor_time timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not between 1 and 14 then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock_shared(hashtext(u::text), today - date '2000-01-01');
  cursor_time := clock_timestamp();
  result := (
    with tasks as (
      select t.id, t.status, t.title, t.goal, t.updated_at, t.planned_at, t.due_at,
             fm_private.group_plan_day(t.planned_at) planned_day, fm_private.group_plan_day(t.due_at) due_day
      from public.fm_tasks t where t.user_id = u and (t.status = 'open' or (t.status = 'done' and t.updated_at > p_updated_since))
    ), placements as (
      select p.id, p.task_id, p.step_id, p.placed_at, p.planned_minutes, p.created_at, p.updated_at, p.outcome, s.title, s.done_at
      from public.fm_placements p left join public.fm_task_nodes s
        on s.id = p.step_id and s.task_id = p.task_id and s.user_id = u and s.is_action and s.archived_at is null
      where p.user_id = u and p.plan_date = today
    ), assignments as (
      select a.task_id, a.plan_date, a.minutes, a.actions, coalesce(a.action_count, 1 + (a.minutes - 1) / 25) action_count,
             a.status, a.updated_at
      from public.fm_day_assignments a
      where a.user_id = u and a.plan_date between today and today + p_days - 1
    ), work as (
      select t.id, count(*) actions, sum(greatest(5, (coalesce(s.minutes, 25) * (100 - s.progress_percent) + 99) / 100)) minutes,
             bool_or(s.minutes is null or s.minutes_source = 'default') estimated,
             (array_agg(n.id order by n.ordinal))[1] action_id, (array_agg(n.title order by n.ordinal))[1] step
      from tasks t cross join lateral fm_private.mcp_task_nodes(u, t.id) n
      join public.fm_task_nodes s on s.id = n.id and s.task_id = t.id and s.user_id = u
      where n.is_action and not n.done and (
        t.planned_day between today and today + p_days - 1 or t.due_day < today + p_days
        or exists (select from assignments a where a.task_id = t.id and a.status = 'active')
      )
      group by t.id
    ), upcoming as (
      select p.task_id, p.step_id, p.placed_at
      from placements p where p.outcome = 'pending' and p.done_at is null
      union all
      select a.task_id, s.action_id, s.starts_at
      from assignments a cross join lateral unnest(a.actions) s
      where a.status = 'active' and (a.plan_date > today or not exists (select from placements))
      union all
      select t.id, w.action_id, t.planned_at from tasks t join work w on w.id = t.id
      where t.planned_day between today and today + p_days - 1
        and not exists (select from assignments a where a.task_id = t.id and a.plan_date = t.planned_day
                        and a.status = 'active' and cardinality(a.actions) > 0)
        and not exists (select from placements p where p.task_id = t.id and p.outcome = 'pending')
    ), preparations as (
      select a.task_id, a.step_id, min(a.placed_at) starts, t.title, n.title step, n.prep_requested
      from upcoming a join tasks t on t.id = a.task_id and t.status = 'open'
      join public.fm_task_nodes n on n.id = a.step_id and n.task_id = t.id and n.user_id = u
      where fm_private.mcp_writes_context(g) and n.ai_assist = 'prep' and n.is_action
        and n.done_at is null and n.archived_at is null
        and a.placed_at < now() + interval '24 hours'
        and (a.placed_at >= now() or (n.prep_requested and fm_private.group_plan_day(a.placed_at) = today))
        and (not n.prep_requested or exists (
          select from public.fm_profiles where user_id = u and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null
        ))
        and not exists (select from public.fm_task_preparations b where b.task_id = n.task_id and b.node_id = n.id)
      group by a.task_id, a.step_id, t.title, n.title, n.prep_requested
    ), items(task_id, id, section, changed, reason, detail) as (
      select p.task_id, p.id::text, 'timed', p.updated_at,
        case when p.outcome = 'done' or p.done_at is not null then 'completed'
             when p.outcome <> 'pending' or p.title is null then 'rescheduled' end,
        jsonb_build_object('start', p.placed_at, 'end', p.placed_at + make_interval(mins => p.planned_minutes), 'step', p.title)
      from placements p
      union all
      select t.id, 'planned:' || t.id, 'timed', coalesce(f.first_at, t.updated_at),
        case when f.first_at is not null then 'rescheduled' end,
        jsonb_build_object('start', t.planned_at, 'end', null, 'step', w.step)
      from tasks t left join work w on w.id = t.id
      left join lateral (select min(created_at) first_at from placements where task_id = t.id) f on t.planned_day = today
      where t.planned_day between today and today + p_days - 1
      union all
      select t.id, t.id || ':' || a.plan_date, 'by_day',
        case when a.status = 'dropped' then a.updated_at when f.first_at is not null then f.first_at
             else greatest(a.updated_at, t.updated_at) end,
        case when a.status = 'dropped' or f.first_at is not null or t.planned_day = a.plan_date then 'rescheduled' end,
        jsonb_build_object('date', a.plan_date, 'action_count', a.action_count,
                           'minutes', a.minutes, 'next_step', coalesce(n.title, w.step))
      from assignments a join tasks t on t.id = a.task_id
      left join work w on w.id = t.id
      left join public.fm_task_nodes n on n.id = (a.actions[1]).action_id and n.task_id = t.id and n.user_id = u
        and n.is_action and n.archived_at is null and n.done_at is null
      left join (select min(created_at) first_at from placements) f on a.plan_date = today
      union all
      select t.id, 'deadline:' || t.id, 'deadlines', greatest(t.updated_at, o.updated_at), null,
        jsonb_build_object('remaining_actions', coalesce(o.remaining_actions, w.actions, 0),
                           'remaining_minutes', coalesce(o.remaining_minutes, w.minutes, 0), 'next_step', w.step,
                           'outlook', coalesce(o.outlook, 'unknown'), 'today_minutes', o.today_minutes,
                           'shortage_minutes', o.shortage_minutes, 'estimated', coalesce(o.estimated, w.estimated, false))
      from tasks t left join work w on w.id = t.id
      left join public.fm_day_outlooks o on o.user_id = u and o.task_id = t.id
        and o.plan_date = today and o.task_updated_at = t.updated_at
      where t.due_day < today + p_days
    ), changes as (
      select i.task_id, i.id, i.section,
        case when i.reason = 'rescheduled' then i.changed else greatest(i.changed, t.updated_at) end updated_at,
        case when t.status = 'done' then 'completed' else i.reason end reason,
        i.detail || jsonb_build_object('title', t.title, 'goal', t.goal, 'due_at', t.due_at) detail
      from items i join tasks t on t.id = i.task_id
      union all
      select r.task_id, r.id, null, max(r.updated_at), 'rescheduled', null
      from fm_private.schedule_removals r where r.user_id = u and r.updated_at > p_updated_since
        and r.plan_date between today and today + p_days - 1 and not exists (select 1 from items i where i.id = r.id)
      group by r.task_id, r.id
    ), results as (
      select case when reason is null then section else 'removed' end bucket,
        jsonb_build_object('id', id, 'task_id', task_id, 'updated_at', updated_at) ||
          case when reason is null then detail else jsonb_build_object('reason', reason) end item
      from changes where (p_updated_since is null and reason is null) or updated_at > p_updated_since
    )
    select jsonb_build_object('server_time', cursor_time, 'plan_date', today,
      'computed_at', (select schedule_computed_at from public.fm_profiles where user_id = u),
      'preparations', (select coalesce(jsonb_agg(jsonb_build_object(
        'task_id', task_id, 'action_id', step_id, 'title', title, 'step', step, 'start', starts
      ) || case when prep_requested then '{"requested":true}'::jsonb else '{}'::jsonb end
        order by prep_requested desc, starts, step_id), '[]') from preparations),
      'timed', coalesce(jsonb_agg(item order by item->>'start', item->>'id') filter (where bucket = 'timed'), '[]'),
      'by_day', coalesce(jsonb_agg(item order by item->>'date', item->>'id') filter (where bucket = 'by_day'), '[]'),
      'deadlines', coalesce(jsonb_agg(item order by item->>'due_at', item->>'id') filter (where bucket = 'deadlines'), '[]'),
      'removed', coalesce(jsonb_agg(item order by item->>'id') filter (where bucket = 'removed'), '[]'))
    from results
  );

  update public.fm_mcp_grants set last_schedule_read_at = greatest(last_schedule_read_at, cursor_time)
    where id = g.id and revoked_at is null;
  if not found then raise exception 'invalid mcp token' using errcode = '28000'; end if;
  return result;
end
$$;

create or replace function public.fm_answer_day_question(p_id text, p_hash text, p_effect jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  change jsonb := p_effect->'task';
  target uuid := change->>'id';
  closing jsonb := p_effect->'question';
  context_reply jsonb := p_effect->'context';
  affected integer;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  insert into public.fm_day_answers (user_id, question_id, option_hash) values (owner_id, p_id, p_hash)
    on conflict do nothing;
  if not found then
    return (select case when option_hash = p_hash then 'replayed' else 'conflict' end
      from public.fm_day_answers where user_id = owner_id and question_id = p_id);
  end if;

  if context_reply is not null then
    perform 1 from public.fm_context_items
      where id = (context_reply->>'id')::uuid and user_id = owner_id and status = 'pending'
        and (expires_at is null or expires_at > now()) for update;
    if not found then raise sqlstate 'PT409' using message = 'question changed'; end if;
    perform public.fm_reply_context((context_reply->>'id')::uuid, (context_reply->>'accept')::boolean);
  end if;

  if change is not null then
    perform 1 from public.fm_tasks where id = target and user_id = owner_id and status = 'open'
      and completed_at is null and updated_at = (change->>'updated_at')::timestamptz for update;
    if not found then raise sqlstate 'PT409' using message = 'task changed'; end if;
  end if;
  if closing is not null then
    update public.fm_task_questions set closed_at = now(), answer = coalesce(options->>((closing->>'option')::int), closing->>'answer')
      where id = (closing->>'id')::uuid and user_id = owner_id and task_id = target and closed_at is null
        and (not (closing ? 'option') or (closing->>'option')::int between 0 and jsonb_array_length(options) - 1);
    if not found then raise sqlstate 'PT409' using message = 'question changed'; end if;
  end if;
  if change ? 'due_at' then
    update public.fm_tasks set due_at = (change->>'due_at')::timestamptz where id = target and user_id = owner_id;
  end if;
  if change ? 'planned_at' then
    update public.fm_tasks set planned_at = null where id = target and user_id = owner_id;
  end if;
  if change ? 'quantity' then
    update public.fm_tasks set quantity = (change->>'quantity')::int where id = target and user_id = owner_id;
  end if;
  if change ? 'nodes' then
    update public.fm_task_nodes n set minutes = coalesce(x.minutes, n.minutes),
      minutes_source = case when x.minutes is not null then 'table' else n.minutes_source end,
      position = coalesce(x.position, n.position), prep_requested = coalesce(x.prep_requested, n.prep_requested)
    from jsonb_to_recordset(change->'nodes') x(id uuid, minutes int, position int, prep_requested boolean)
    where n.id = x.id and n.task_id = target and n.user_id = owner_id and n.archived_at is null and n.done_at is null
      and (x.minutes is null or coalesce(n.minutes_source, '') not in ('stated', 'observed'))
      and (x.prep_requested is not true or (
        exists (select from public.fm_mcp_grants g where g.user_id = owner_id and g.revoked_at is null
          and fm_private.mcp_writes_context(g))
        and exists (select from public.fm_profiles p where p.user_id = owner_id
          and p.ai_consent_version in ('ai-v2','ai-v3') and p.ai_consent_at is not null)
        and not exists (select from public.fm_task_preparations r where r.task_id = target and r.node_id = n.id)
      ));
    get diagnostics affected = row_count;
    if affected <> jsonb_array_length(change->'nodes') then raise sqlstate 'PT409' using message = 'action changed'; end if;
  end if;
  return 'applied';
end
$$;

create or replace function fm_private.preparation_access(p_user uuid, p_grant uuid) returns text
language plpgsql security invoker set search_path = '' as $$
begin
  perform from public.fm_mcp_grants g where g.user_id = p_user and (p_grant is null or g.id = p_grant)
    and g.revoked_at is null and fm_private.mcp_writes_context(g) order by g.id limit 1 for share;
  if not found then return 'preparation_connection_required'; end if;
  perform from public.fm_profiles where user_id = p_user and ai_consent_version in ('ai-v2','ai-v3') and ai_consent_at is not null for share;
  if not found then return 'ai_consent_required'; end if;
  return 'allowed';
end $$;

create or replace trigger fm_discard_consent_dialogues after update of ai_consent_version, ai_consent_at on public.fm_profiles
  for each row when (new.ai_consent_version not in ('ai-v2','ai-v3') or new.ai_consent_at is null)
  execute function fm_private.discard_dialogues();

commit;
