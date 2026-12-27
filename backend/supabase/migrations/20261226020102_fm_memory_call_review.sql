begin;
set local lock_timeout = '2s';

create function fm_private.replace_call_memory() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  change jsonb := new.detail->'memoryChange';
  info jsonb := new.detail->'memoryInfo';
  previous jsonb := info->'replacement';
  observed timestamptz;
  saved uuid;
begin
  select started_at into observed from public.fm_calls where id = new.call_id and user_id = new.user_id and user_id = auth.uid();
  if not found or old.accepted is not null or new.item_group <> 'memory'
    or previous->>'target' is distinct from 'memory' or previous->>'id' is distinct from change->>'id'
    or previous->>'before' is distinct from change->>'before' or previous->>'relation' not in ('refines','contradicts')
    then raise sqlstate 'PT409' using message = 'invalid replacement'; end if;
  insert into public.fm_memories (user_id, call_id, kind, body, context_kind, context, source, basis, confidence, observed_at)
    values (new.user_id, new.call_id, 'long', new.title, change->>'contextKind', nullif(change->'context','null'),
      'call', coalesce(info->>'basis', 'said'), coalesce((info->>'confidence')::smallint, 0), observed) returning id into saved;
  update public.fm_memories set superseded_by = saved, superseded_at = now()
    where user_id = new.user_id and id = (change->>'id')::uuid and body = change->>'before' and kind = 'long'
      and confirmed_at is not null and superseded_by is null and superseded_at is null;
  if not found then raise sqlstate 'PT409' using message = 'memory changed'; end if;
  return null;
end $$;
revoke all on function fm_private.replace_call_memory() from public, anon, authenticated, service_role;
create trigger fm_replace_call_memory after update of accepted on public.fm_call_items
  for each row when (new.accepted and old.accepted is distinct from true
    and new.detail #>> '{memoryChange,action}' = 'update' and new.detail #>> '{memoryInfo,replacement,relation}' is not null)
  execute function fm_private.replace_call_memory();

create or replace function public.fm_apply_call_review(
  p_call_id uuid, p_item_ids uuid[], p_tasks jsonb, p_steps jsonb, p_plans jsonb, p_memories jsonb, p_weights jsonb,
  p_category_colors text[], p_end_call boolean
)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_want uuid[] := coalesce(p_item_ids, '{}');
  v_all uuid[];
  v_claim uuid[];
  v_plan record;
  v_weight record;
  v_locked integer;
  v_observed timestamptz;
begin
  select started_at into v_observed from public.fm_calls where id = p_call_id and user_id = auth.uid();
  if not found then return null; end if;
  select coalesce(array_agg(i.id), '{}') into v_all
    from (select id from public.fm_call_items where call_id = p_call_id order by id for update) i;
  if not (v_want <@ v_all) then return null; end if;

  if exists (
    select 1 from jsonb_to_recordset(p_memories) as m(item_id uuid)
    join public.fm_call_items i on i.id = m.item_id
    where i.call_id = p_call_id and i.item_group = 'plan'
  ) then return null; end if;

  select coalesce(array_agg(id), '{}') into v_claim
    from public.fm_call_items where id = any(v_want) and accepted is distinct from true;
  if exists (
    select 1 from public.fm_call_items i
    where i.id = any(v_claim) and (
      (i.detail ? 'memoryChange' and (
        i.item_group <> 'memory' or i.accepted is false or jsonb_typeof(i.detail -> 'callRule') = 'object'
        or coalesce(i.detail #>> '{memoryChange,action}', '') not in ('add', 'update', 'remove')
      ))
      or (i.item_group = 'task' and (
        (select count(*) from jsonb_to_recordset(p_tasks) as t(item_id uuid) where t.item_id = i.id) <> 1
        or exists (select 1 from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id)
      ))
      or (i.item_group = 'plan' and exists (
        select 1 from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id
      ))
      or (i.item_group = 'memory' and (
        (select count(*) from jsonb_to_recordset(p_memories) as m(item_id uuid) where m.item_id = i.id)
        + (select count(*) from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id)
        <> case when i.detail ? 'memoryChange' or jsonb_typeof(i.detail -> 'callRule') = 'object' then 0 else 1 end
      ))
    )
  ) then return null; end if;

  perform m.id from public.fm_memories m
    where m.user_id = auth.uid() and m.kind = 'long' and m.superseded_at is null and m.superseded_by is null and exists (
      select 1 from public.fm_call_items i where i.id = any(v_claim)
        and i.detail #>> '{memoryChange,action}' in ('update', 'remove')
        and i.detail #>> '{memoryChange,id}' = m.id::text and i.detail #>> '{memoryChange,before}' = m.body
    ) order by m.id for update;
  get diagnostics v_locked = row_count;
  if v_locked <> (select count(*) from public.fm_call_items where id = any(v_claim)
    and detail #>> '{memoryChange,action}' in ('update', 'remove')) then return null; end if;

  insert into public.fm_memories (call_id, kind, body, context_kind, context, source, basis, confidence, observed_at)
    select p_call_id, 'long', title, detail #>> '{memoryChange,contextKind}',
      nullif(detail #> '{memoryChange,context}', 'null'::jsonb), 'call', coalesce(detail #>> '{memoryInfo,basis}', 'said'),
      coalesce((detail #>> '{memoryInfo,confidence}')::smallint, 0), v_observed
    from public.fm_call_items
    where id = any(v_claim) and detail #>> '{memoryChange,action}' = 'add';
  update public.fm_memories m set body = i.title, call_id = p_call_id, source = 'call', confirmed_at = now(), observed_at = v_observed,
      context_kind = i.detail #>> '{memoryChange,contextKind}',
      context = nullif(i.detail #> '{memoryChange,context}', 'null'::jsonb)
    from public.fm_call_items i where i.id = any(v_claim) and i.detail #>> '{memoryChange,action}' = 'update'
      and i.detail #>> '{memoryInfo,replacement,relation}' is null
      and m.user_id = auth.uid() and m.id::text = i.detail #>> '{memoryChange,id}';
  delete from public.fm_memories m using public.fm_call_items i
    where i.id = any(v_claim) and i.detail #>> '{memoryChange,action}' = 'remove'
      and m.user_id = auth.uid() and m.id::text = i.detail #>> '{memoryChange,id}';

  with wanted as (
    select distinct x.category as name
    from (
      select t.item_id, t.category from jsonb_to_recordset(p_tasks) as t(item_id uuid, category text)
      union all
      select m.item_id, m.category from jsonb_to_recordset(p_memories) as m(item_id uuid, category text)
    ) x
    where x.item_id = any(v_claim) and x.category is not null
      and not exists (select 1 from public.fm_categories c where c.name = x.category)
  ), numbered as (
    select w.name,
           ((select count(*) from public.fm_categories) + row_number() over (order by w.name) - 1)::int as position
    from wanted w
  )
  insert into public.fm_categories (name, color, position)
    select n.name, p_category_colors[n.position % cardinality(p_category_colors) + 1], n.position
    from numbered n
    on conflict (user_id, name) do nothing;

  insert into public.fm_tasks (id, title, category_id, due_at, planned_at, goal, kind, quantity, status, source, decompose_failed)
    select t.id, t.title, c.id, t.due_at, t.planned_at, coalesce(t.goal, ''), t.kind, t.quantity, 'open', 'call', true
    from jsonb_to_recordset(p_tasks) as t(
      item_id uuid, id uuid, title text, category text, due_at timestamptz, planned_at timestamptz, goal text, kind text, quantity int
    )
    join public.fm_call_items i on i.id = t.item_id and i.item_group = 'task'
    left join public.fm_categories c on c.name = t.category
    where i.id = any(v_claim);

  insert into public.fm_task_steps (task_id, title, minutes, position)
    select s.task_id, s.title, s.minutes, s.position
    from jsonb_to_recordset(p_steps) as s(task_id uuid, title text, minutes int, position int)
    join jsonb_to_recordset(p_tasks) as t(item_id uuid, id uuid) on t.id = s.task_id
    join public.fm_call_items i on i.id = t.item_id and i.item_group = 'task'
    where i.id = any(v_claim);

  for v_plan in
    select p.task_id, p.task_title, p.due_at, p.planned_at
    from jsonb_to_recordset(p_plans) as p(item_id uuid, task_id uuid, task_title text, due_at timestamptz, planned_at timestamptz)
    join public.fm_call_items i on i.id = p.item_id and i.item_group = 'plan'
    where i.id = any(v_claim) and (p.task_id is not null or p.task_title is not null)
      and (p.due_at is not null or p.planned_at is not null)
    order by p.item_id
  loop
    update public.fm_tasks t set
        due_at = coalesce(v_plan.due_at, t.due_at),
        planned_at = coalesce(v_plan.planned_at, t.planned_at)
      where t.status = 'open' and t.id = coalesce(v_plan.task_id, (
        select (array_agg(o.id))[1] from public.fm_tasks o
          where o.status = 'open' and o.title = v_plan.task_title
          having count(*) = 1
      )) and (v_plan.task_id is not null or t.title = v_plan.task_title);
  end loop;

  insert into public.fm_memories (call_id, kind, body, expires_at, context_kind, context, source, basis, confidence, observed_at)
    select p_call_id, m.kind, m.body, m.expires_at,
      case when m.kind = 'long' then i.detail #>> '{memoryInfo,contextKind}' end,
      case when m.kind = 'long' then nullif(i.detail #> '{memoryInfo,context}', 'null') end,
      'call', coalesce(i.detail #>> '{memoryInfo,basis}', 'said'),
      coalesce((i.detail #>> '{memoryInfo,confidence}')::smallint, 0), v_observed
    from jsonb_to_recordset(p_memories) as m(item_id uuid, kind text, body text, expires_at timestamptz)
    join public.fm_call_items i on i.id = m.item_id and i.item_group = 'memory'
    where i.id = any(v_claim);

  for v_weight in
    select e.value ->> 'kind' as kind, e.value ->> 'phase_key' as phase_key,
           (e.value ->> 'multiplier')::numeric as multiplier, (e.value ->> 'skip')::boolean as skip
    from jsonb_array_elements(p_weights) with ordinality as e(value, n)
    join public.fm_call_items i on i.id = (e.value ->> 'item_id')::uuid and i.item_group = 'memory'
    where i.id = any(v_claim)
    order by e.n
  loop
    if v_weight.multiplier = 1 and not v_weight.skip then
      delete from public.fm_task_kind_weights where kind = v_weight.kind and phase_key = v_weight.phase_key and source = 'call';
    else
      insert into public.fm_task_kind_weights (kind, phase_key, multiplier, skip, source)
        values (v_weight.kind, v_weight.phase_key, v_weight.multiplier, v_weight.skip, 'call')
        on conflict (user_id, kind, phase_key)
        do update set multiplier = excluded.multiplier, skip = excluded.skip, source = 'call', updated_at = now();
    end if;
  end loop;

  update public.fm_call_items set accepted = true where id = any(v_claim);
  update public.fm_call_items set accepted = false where id = any(v_all) and accepted is null;
  if p_end_call then
    update public.fm_calls set ended_at = now() where id = p_call_id and ended_at is null;
  end if;
  return (select count(*)::int from public.fm_call_items where id = any(v_want) and accepted);
end
$$;

commit;
