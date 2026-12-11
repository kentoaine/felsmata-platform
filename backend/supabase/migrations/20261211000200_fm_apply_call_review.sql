-- 通話の確認で承認した項目を反映する。fm_apply_call_items との違いは3つ。
-- 1. 記憶に残す項目は、記憶(p_memories)か進め方の重み(p_weights)のどちらかにちょうど1件ある。
-- 2. 新しいタスクには類型(kind)と量(quantity)も書く。
-- 3. 今回新しく承認に変わった項目の重みだけを、承認と同じトランザクションで書く。
-- 引数を足した同名の関数は別の関数になり、8引数の呼び出しと紛れるので、新しい名前にして古い関数は残す。
create function public.fm_apply_call_review(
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
  v_target uuid;
begin
  select coalesce(array_agg(i.id), '{}') into v_all
    from (select id from public.fm_call_items where call_id = p_call_id order by id for update) i;
  if not (v_want <@ v_all) then return null; end if;

  select coalesce(array_agg(id), '{}') into v_claim
    from public.fm_call_items where id = any(v_want) and accepted is distinct from true;
  if exists (
    select 1 from public.fm_call_items i
    where i.id = any(v_claim) and (
      (i.item_group = 'task' and (
        (select count(*) from jsonb_to_recordset(p_tasks) as t(item_id uuid) where t.item_id = i.id) <> 1
        or exists (select 1 from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id)
      ))
      or (i.item_group = 'plan' and (
        (select count(*) from jsonb_to_recordset(p_memories) as m(item_id uuid) where m.item_id = i.id) <> 1
        or exists (select 1 from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id)
      ))
      or (i.item_group = 'memory' and (
        (select count(*) from jsonb_to_recordset(p_memories) as m(item_id uuid) where m.item_id = i.id)
        + (select count(*) from jsonb_to_recordset(p_weights) as w(item_id uuid) where w.item_id = i.id) <> 1
      ))
    )
  ) then return null; end if;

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
    select o.id into v_target from public.fm_tasks o
      where o.status = 'open' and (o.id = v_plan.task_id or (v_plan.task_id is null and o.title = v_plan.task_title))
      order by o.due_at asc nulls last, o.created_at asc limit 1;
    update public.fm_tasks set
        due_at = coalesce(v_plan.due_at, due_at),
        planned_at = coalesce(v_plan.planned_at, planned_at)
      where id = v_target;
  end loop;

  insert into public.fm_memories (call_id, kind, body, expires_at)
    select p_call_id, m.kind, m.body, m.expires_at
    from jsonb_to_recordset(p_memories) as m(item_id uuid, kind text, body text, expires_at timestamptz)
    join public.fm_call_items i on i.id = m.item_id and i.item_group in ('plan', 'memory')
    where i.id = any(v_claim);

  -- 重みは渡された順に1件ずつ書く。同じ(類型, 工程)が複数あっても、あとのものが残る。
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

revoke all on function public.fm_apply_call_review(uuid, uuid[], jsonb, jsonb, jsonb, jsonb, jsonb, text[], boolean) from public, anon;
grant execute on function public.fm_apply_call_review(uuid, uuid[], jsonb, jsonb, jsonb, jsonb, jsonb, text[], boolean) to authenticated;
