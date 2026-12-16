begin;

-- 通話の重みや本人の申告を含み、実績の倍率だけを掛ける前の分数。見積もりどおりに終えた後も補正を保つ。
alter table public.fm_tasks add column estimate_before_actuals int check (estimate_before_actuals between 5 and 2400);
create index fm_tasks_completed_kind on public.fm_tasks (user_id, kind, completed_at desc nulls last, id)
  where status = 'done';

-- 工程や歩と同じ計画の分数を残し、競合時は更新しない。
create or replace function public.fm_replace_task_plan(p_task_id uuid, p_plan jsonb, p_done_minutes int)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  phase jsonb;
  step jsonb;
  phase_keys text[] := '{}';
  inserted_steps int;
  last_position integer;
  done_total int;
begin
  -- 同じタスクの計画はここで直列化し、先の計画が確定した後の歩を置き換える。
  perform 1 from public.fm_tasks where id = p_task_id for update;
  if not found then return null; end if;

  if p_done_minutes is null or p_done_minutes < 0 then
    raise check_violation using message = 'invalid done minutes';
  end if;
  if pg_catalog.jsonb_typeof(p_plan) is distinct from 'object' then
    raise check_violation using message = 'plan must be an object';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'phases') is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_plan -> 'phases') not between 1 and 12 then
    raise check_violation using message = 'expected 1 to 12 phases';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'steps') is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_plan -> 'steps') not between 1 and 120 then
    raise check_violation using message = 'expected 1 to 120 steps';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'kind') is distinct from 'string'
     or (p_plan ->> 'kind') !~ '^[a-z][a-z0-9_]{1,31}$' then
    raise check_violation using message = 'invalid kind';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'quantity') is distinct from 'number'
     or (p_plan ->> 'quantity') !~ '^[0-9]{1,7}$'
     or (p_plan ->> 'quantity')::int not between 1 and 1000000 then
    raise check_violation using message = 'invalid quantity';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'estimate_minutes') is distinct from 'number'
     or (p_plan ->> 'estimate_minutes') !~ '^[0-9]{1,4}$'
     or (p_plan ->> 'estimate_minutes')::int not between 5 and 2400 then
    raise check_violation using message = 'estimate minutes must be an integer from 5 to 2400';
  end if;
  if p_plan ? 'estimate_before_actuals' and (
      pg_catalog.jsonb_typeof(p_plan -> 'estimate_before_actuals') is distinct from 'number'
      or (p_plan ->> 'estimate_before_actuals') !~ '^[0-9]{1,4}$') then
    raise check_violation using message = 'invalid estimate before actuals';
  end if;
  if (p_plan ->> 'estimate_source') is null or (p_plan ->> 'estimate_source') <> all (array['table', 'llm', 'stated']) then
    raise check_violation using message = 'invalid estimate source';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'estimate_scale') not in ('number', 'null')
     and (p_plan -> 'estimate_scale') is not null then
    raise check_violation using message = 'invalid estimate scale';
  end if;
  if (p_plan ->> 'load') is null or (p_plan ->> 'load') <> all (array['light', 'normal', 'heavy']) then
    raise check_violation using message = 'invalid task load';
  end if;
  if pg_catalog.jsonb_typeof(p_plan -> 'goal') is distinct from 'string' then
    raise check_violation using message = 'goal must be a string';
  end if;

  for phase in select value from pg_catalog.jsonb_array_elements(p_plan -> 'phases') loop
    if pg_catalog.jsonb_typeof(phase) is distinct from 'object'
       or pg_catalog.jsonb_typeof(phase -> 'key') is distinct from 'string'
       or (phase ->> 'key') !~ '^[a-z][a-z0-9_]{1,31}$' then
      raise check_violation using message = 'invalid phase key';
    end if;
    if (phase ->> 'key') = any (phase_keys) then
      raise check_violation using message = 'duplicate phase key';
    end if;
    phase_keys := phase_keys || (phase ->> 'key');
    if pg_catalog.jsonb_typeof(phase -> 'title') is distinct from 'string'
       or pg_catalog.char_length(phase ->> 'title') not between 1 and 60 then
      raise check_violation using message = 'invalid phase title';
    end if;
    if pg_catalog.jsonb_typeof(phase -> 'todo') is distinct from 'string'
       or pg_catalog.char_length(phase ->> 'todo') > 120 then
      raise check_violation using message = 'invalid phase todo';
    end if;
    if pg_catalog.jsonb_typeof(phase -> 'minutes') is distinct from 'number'
       or (phase ->> 'minutes') !~ '^[0-9]{1,4}$' or (phase ->> 'minutes')::int > 2400
       or pg_catalog.jsonb_typeof(phase -> 'base_minutes') is distinct from 'number'
       or (phase ->> 'base_minutes') !~ '^[0-9]{1,4}$' or (phase ->> 'base_minutes')::int > 2400 then
      raise check_violation using message = 'phase minutes must be integers from 0 to 2400';
    end if;
    if (phase ->> 'load') is null or (phase ->> 'load') <> all (array['light', 'normal', 'heavy']) then
      raise check_violation using message = 'invalid phase load';
    end if;
    if pg_catalog.jsonb_typeof(phase -> 'position') is distinct from 'number'
       or (phase ->> 'position') !~ '^[0-9]{1,4}$'
       or pg_catalog.jsonb_typeof(phase -> 'skipped') is distinct from 'boolean' then
      raise check_violation using message = 'invalid phase position or skipped';
    end if;
  end loop;

  for step in select value from pg_catalog.jsonb_array_elements(p_plan -> 'steps') loop
    if pg_catalog.jsonb_typeof(step) is distinct from 'object'
       or pg_catalog.jsonb_typeof(step -> 'phase_key') is distinct from 'string'
       or not ((step ->> 'phase_key') = any (phase_keys)) then
      raise check_violation using message = 'step phase is not in the plan';
    end if;
    if pg_catalog.jsonb_typeof(step -> 'title') is distinct from 'string'
       or pg_catalog.char_length(step ->> 'title') not between 1 and 120 then
      raise check_violation using message = 'invalid step title';
    end if;
    if pg_catalog.jsonb_typeof(step -> 'minutes') is distinct from 'number'
       or (step ->> 'minutes') !~ '^[0-9]{1,2}$' or (step ->> 'minutes')::int not between 5 and 25 then
      raise check_violation using message = 'step minutes must be an integer from 5 to 25';
    end if;
  end loop;

  -- 完了の切り替え(fm_set_step_done)が歩の行だけを掴むので、合計を数える前に同じ行を掴んで待つ。
  perform 1 from public.fm_task_steps s where s.task_id = p_task_id for update;
  select coalesce(pg_catalog.sum(s.minutes), 0) into done_total
    from public.fm_task_steps s where s.task_id = p_task_id and s.done_at is not null;
  if done_total <> p_done_minutes then
    return pg_catalog.jsonb_build_object('conflict', true);
  end if;

  delete from public.fm_task_steps where task_id = p_task_id and done_at is null;

  insert into public.fm_task_phases (task_id, phase_key, title, todo, minutes, base_minutes, load, position, skipped)
    select p_task_id, e.value ->> 'key', e.value ->> 'title', e.value ->> 'todo',
      (e.value ->> 'minutes')::int, (e.value ->> 'base_minutes')::int, e.value ->> 'load',
      (e.value ->> 'position')::int, (e.value -> 'skipped')::boolean
    from pg_catalog.jsonb_array_elements(p_plan -> 'phases') as e(value)
    on conflict (task_id, phase_key) do update set
      title = excluded.title, todo = excluded.todo, minutes = excluded.minutes,
      base_minutes = excluded.base_minutes, load = excluded.load, position = excluded.position,
      skipped = excluded.skipped;

  -- 計画に無い工程は、完了した歩が残っていなければ消す。
  delete from public.fm_task_phases p
    where p.task_id = p_task_id and not (p.phase_key = any (phase_keys))
      and not exists (select 1 from public.fm_task_steps s where s.phase_id = p.id);

  -- 完了した歩が残っているために消せなかった古い工程は、計画の工程のあとに並べる。
  update public.fm_task_phases p set position = 1000 + p.position
    where p.task_id = p_task_id and not (p.phase_key = any (phase_keys)) and p.position < 1000;

  select coalesce(pg_catalog.max(s.position), -1) into last_position
    from public.fm_task_steps s where s.task_id = p_task_id;

  insert into public.fm_task_steps (task_id, phase_id, title, minutes, position)
    select p_task_id, p.id, e.value ->> 'title', (e.value ->> 'minutes')::int, last_position + e.ordinality
    from pg_catalog.jsonb_array_elements(p_plan -> 'steps') with ordinality as e(value, ordinality)
    join public.fm_task_phases p on p.task_id = p_task_id and p.phase_key = e.value ->> 'phase_key';
  get diagnostics inserted_steps = row_count;

  update public.fm_tasks t set
    kind = p_plan ->> 'kind',
    quantity = (p_plan ->> 'quantity')::int,
    estimate_minutes = (p_plan ->> 'estimate_minutes')::int,
    estimate_before_actuals = (p_plan ->> 'estimate_before_actuals')::int,
    estimate_source = p_plan ->> 'estimate_source',
    estimate_scale = (p_plan ->> 'estimate_scale')::numeric,
    load = p_plan ->> 'load',
    goal = case when t.goal = '' then p_plan ->> 'goal' else t.goal end,
    decompose_failed = false
  where t.id = p_task_id;

  return pg_catalog.jsonb_build_object('steps', inserted_steps);
end
$$;

-- 類型を指定したときだけ、完走した集中と補正前の見積もりを使う。実績一覧は途中で切り上げた時間も含む。
create function public.fm_task_actuals(p_limit integer, p_kind text)
returns table(task_id uuid, estimated_minutes integer, actual_minutes integer, sessions integer, completed_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select t.id, estimate.minutes, focus.actual_minutes, focus.sessions, t.completed_at
  from public.fm_tasks t
  cross join lateral (
    select coalesce(
      case when p_kind is not null then coalesce(t.estimate_before_actuals, t.estimate_minutes) end,
      (select sum(s.minutes)::integer from public.fm_task_steps s where s.task_id = t.id and s.user_id = t.user_id)
    ) as minutes
  ) estimate
  cross join lateral (
    select round(sum(greatest(0, least(
      extract(epoch from (f.ended_at - f.started_at)) - coalesce(f.paused_seconds, 0),
      f.planned_minutes * 60
    ))) / 60.0)::integer as actual_minutes,
      count(*)::integer as sessions
    from public.fm_focus_sessions f
    where f.user_id = t.user_id and f.task_id = t.id and f.ended_at is not null
      and (p_kind is null or f.completed)
  ) focus
  where t.status = 'done' and estimate.minutes > 0 and focus.actual_minutes > 0
    and (p_kind is null or (t.kind = p_kind and t.completed_at is not null and not t.decompose_failed))
  order by t.completed_at desc nulls last, t.id
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

revoke all on function public.fm_task_actuals(integer, text) from public, anon;
grant execute on function public.fm_task_actuals(integer, text) to authenticated;

create or replace function public.fm_task_actuals(p_limit integer default 50)
returns table(task_id uuid, estimated_minutes integer, actual_minutes integer, sessions integer, completed_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select * from public.fm_task_actuals(p_limit, null);
$$;

commit;
