create function public.fm_replace_task_steps(p_task_id uuid, p_steps jsonb, p_goal text, p_load text)
returns setof public.fm_task_steps
language plpgsql security invoker set search_path = '' as $$
declare
  step jsonb;
  step_minutes numeric;
  last_position integer;
begin
  -- 同じタスクの分解はここで直列化し、先の分解が確定した後の歩を置き換える。
  perform 1 from public.fm_tasks where id = p_task_id for update;
  if not found then return; end if;

  if p_load is null or p_load not in ('light', 'normal', 'heavy') then
    raise check_violation using message = 'invalid task load';
  end if;
  if pg_catalog.jsonb_typeof(p_steps) is distinct from 'array' then
    raise check_violation using message = 'steps must be an array';
  end if;
  if pg_catalog.jsonb_array_length(p_steps) not between 1 and 12 then
    raise check_violation using message = 'expected 1 to 12 steps';
  end if;

  for step in select value from pg_catalog.jsonb_array_elements(p_steps) loop
    if pg_catalog.jsonb_typeof(step -> 'title') is distinct from 'string'
       or pg_catalog.char_length(step ->> 'title') not between 1 and 120 then
      raise check_violation using message = 'invalid step title';
    end if;
    if pg_catalog.jsonb_typeof(step -> 'minutes') is distinct from 'number' then
      raise check_violation using message = 'step minutes must be a number';
    end if;
    step_minutes := (step ->> 'minutes')::numeric;
    if step_minutes not between 5 and 25 or step_minutes <> pg_catalog.trunc(step_minutes) then
      raise check_violation using message = 'step minutes must be an integer from 5 to 25';
    end if;
  end loop;

  delete from public.fm_task_steps where task_id = p_task_id and done_at is null;
  select coalesce(pg_catalog.max(s.position), -1) into last_position
    from public.fm_task_steps s where s.task_id = p_task_id;

  return query
    with inserted as (
      insert into public.fm_task_steps (task_id, title, minutes, position)
        select p_task_id, s.value ->> 'title', (s.value -> 'minutes')::integer, last_position + s.ordinality
        from pg_catalog.jsonb_array_elements(p_steps) with ordinality as s(value, ordinality)
        returning *
    )
    select * from inserted order by position;

  update public.fm_tasks t set
    goal = case when t.goal = '' then coalesce(p_goal, '') else t.goal end,
    load = p_load,
    decompose_failed = false
  where t.id = p_task_id;
end
$$;

revoke all on function public.fm_replace_task_steps(uuid, jsonb, text, text) from public, anon;
grant execute on function public.fm_replace_task_steps(uuid, jsonb, text, text) to authenticated;
