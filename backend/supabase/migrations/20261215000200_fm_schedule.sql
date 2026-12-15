begin;

drop function public.fm_queue_prep_requests(timestamptz, timestamptz, jsonb),
  public.fm_mcp_prep_claim(text, text, integer), public.fm_mcp_prep_complete(text, uuid, text, jsonb, text),
  public.fm_mcp_today(text, date), public.fm_mcp_condition(text, date), public.fm_mcp_tasks(text),
  fm_private.prep_sweep(uuid);
drop table public.fm_prep_requests;
drop function public.fm_prep_links_ok(jsonb), public.fm_prep_memories_ok(jsonb);

alter table public.fm_profiles add column schedule_computed_at timestamptz;
alter table public.fm_tasks add column updated_at timestamptz not null default now();
alter table public.fm_placements add column updated_at timestamptz not null default now();

create table public.fm_day_assignments (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  task_id uuid not null references public.fm_tasks on delete cascade,
  plan_date date not null,
  minutes int not null check (minutes > 0),
  status text not null default 'active' check (status in ('active', 'dropped')),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, task_id, plan_date)
);
create index fm_day_assignments_task on public.fm_day_assignments(task_id);
alter table public.fm_day_assignments enable row level security;
revoke all on public.fm_day_assignments from public, anon, authenticated;
grant select, insert, update, delete on public.fm_day_assignments to authenticated;
create policy fm_day_assignments_own on public.fm_day_assignments for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy fm_day_assignments_own_task on public.fm_day_assignments as restrictive for all to authenticated
  using (true) with check (exists (select 1 from public.fm_tasks t where t.id = fm_day_assignments.task_id));

create function public.fm_replace_day_assignments(
  p_plan_date date, p_assignments jsonb, p_now timestamptz, p_placements jsonb
) returns void
language sql security invoker set search_path = '' as $$
  -- 当日の配置と同じ本人・計画日のロックを配分の置き換えまで保持する。
  select public.fm_record_placements(p_plan_date, p_now, p_placements);

  insert into public.fm_day_assignments as a (task_id, plan_date, minutes)
    select t.id, x.plan_date, x.minutes
    from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date, minutes int)
    join public.fm_tasks t on t.id = x.task_id and t.status = 'open'
    where x.plan_date > p_plan_date
    order by t.id, x.plan_date for share of t
  on conflict (user_id, task_id, plan_date) do update
    set status = 'active', minutes = excluded.minutes, updated_at = clock_timestamp()
    where a.status <> 'active' or a.minutes <> excluded.minutes;

  update public.fm_day_assignments a set status = 'dropped', updated_at = clock_timestamp()
  where a.user_id = (select auth.uid()) and a.status = 'active' and a.plan_date > p_plan_date
    and not exists (select 1 from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date)
                    where x.task_id = a.task_id and x.plan_date = a.plan_date);
  delete from public.fm_day_assignments where user_id = (select auth.uid())
    and (plan_date < p_plan_date or (status = 'dropped' and updated_at < now() - interval '14 days'));
$$;
revoke all on function public.fm_replace_day_assignments(date, jsonb, timestamptz, jsonb) from public, anon;
grant execute on function public.fm_replace_day_assignments(date, jsonb, timestamptz, jsonb) to authenticated;

create function fm_private.stamp_schedule_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end
$$;
create trigger fm_tasks_updated before update on public.fm_tasks for each row
  when (old.* is distinct from new.*) execute function fm_private.stamp_schedule_update();
create trigger fm_placements_updated before update on public.fm_placements for each row
  when (old.* is distinct from new.*) execute function fm_private.stamp_schedule_update();

create function fm_private.touch_schedule_task() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op <> 'UPDATE' or old is distinct from new then
    update public.fm_tasks set updated_at = clock_timestamp() where id in (old.task_id, new.task_id);
  end if;
  return null;
end
$$;
create trigger fm_steps_changed after insert or update or delete on public.fm_task_steps
  for each row execute function fm_private.touch_schedule_task();
create trigger fm_phases_changed after insert or update or delete on public.fm_task_phases
  for each row execute function fm_private.touch_schedule_task();
revoke all on function fm_private.stamp_schedule_update(), fm_private.touch_schedule_task() from public, anon, authenticated;

-- 約束・締切の期間外への移動や親の削除後も、元の日時や題名を残さず取り消しを伝える。
create table fm_private.schedule_removals (
  user_id uuid not null references auth.users on delete cascade, task_id uuid not null,
  id text not null, plan_date date not null, updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id, plan_date)
);
alter table fm_private.schedule_removals enable row level security;
revoke all on fm_private.schedule_removals from public, anon, authenticated;

create function fm_private.record_plan_time() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
begin
  if u is null then return null; end if;
  insert into public.fm_profiles (user_id, schedule_computed_at) values (u, clock_timestamp())
    on conflict (user_id) do update set schedule_computed_at = excluded.schedule_computed_at;
  delete from fm_private.schedule_removals where user_id = u and plan_date < fm_private.group_plan_day(now());
  return null;
end
$$;
-- 空の計画と全行が同じ再計画でも、記録に成功した時刻は進める。
create trigger fm_plan_computed after insert on public.fm_placements
  for each statement execute function fm_private.record_plan_time();
revoke all on function fm_private.record_plan_time() from public, anon, authenticated;

create function fm_private.remember_removed_schedule() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  today date := fm_private.group_plan_day(now());
begin
  if old.status <> 'open' or not exists (select 1 from auth.users where id = old.user_id) then return old; end if;
  insert into fm_private.schedule_removals(user_id, task_id, id, plan_date)
    select old.user_id, old.id, x.id, x.day from (
      select 'planned:' || old.id as id, fm_private.group_plan_day(old.planned_at) as day
        where old.planned_at is distinct from new.planned_at or new.status = 'inbox'
      union all select 'deadline:' || old.id, fm_private.group_plan_day(old.due_at)
        where old.due_at is distinct from new.due_at or new.status = 'inbox'
      union all select p.id::text, p.plan_date from public.fm_placements p
        where (tg_op = 'DELETE' or new.status = 'inbox') and p.user_id = old.user_id and p.task_id = old.id and p.outcome = 'pending'
      union all select old.id || ':' || a.plan_date, a.plan_date from public.fm_day_assignments a
        where (tg_op = 'DELETE' or new.status = 'inbox') and a.user_id = old.user_id and a.task_id = old.id and a.status = 'active'
    ) x where x.day >= today and x.day < today + 14
    on conflict (user_id, id, plan_date) do update set updated_at = excluded.updated_at;
  return old;
end
$$;
create trigger fm_schedule_times_changed after update of planned_at, due_at, status on public.fm_tasks
  for each row execute function fm_private.remember_removed_schedule();
create trigger fm_schedule_task_deleted before delete on public.fm_tasks
  for each row execute function fm_private.remember_removed_schedule();
revoke all on function fm_private.remember_removed_schedule() from public, anon, authenticated;

update public.fm_mcp_grants set revoked_at = now() where scope <> 'schedule' and revoked_at is null;
create or replace function fm_private.mcp_grant(p_token_hash text) returns public.fm_mcp_grants
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype;
begin
  select gr.* into g from fm_private.mcp_tokens t join public.fm_mcp_grants gr on gr.id = t.grant_id
    where t.token_hash = p_token_hash and t.kind = 'access' and t.expires_at > now()
      and gr.revoked_at is null and gr.scope = 'schedule';
  if not found then raise exception 'invalid mcp token' using errcode = '28000'; end if;
  if g.last_used_at is null or g.last_used_at < now() - interval '1 minute' then
    update public.fm_mcp_grants set last_used_at = now() where id = g.id;
  end if;
  return g;
end
$$;

create function public.fm_mcp_tasks(p_token_hash text, p_updated_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at, 'planned_at', t.planned_at, 'updated_at', t.updated_at,
    'steps', (select coalesce(jsonb_agg(jsonb_build_object('title', s.title, 'minutes', s.minutes,
              'done', s.done_at is not null) order by s.position, s.id), '[]')
              from public.fm_task_steps s where s.task_id = t.id and s.user_id = u)
  ) order by t.due_at nulls last, t.id), '[]') from public.fm_tasks t
  where t.user_id = u and t.status = 'open' and (p_updated_since is null or t.updated_at > p_updated_since));
end
$$;

create function public.fm_mcp_schedule(p_token_hash text, p_days int default 7, p_updated_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  today date := fm_private.group_plan_day(now());
  cursor_time timestamptz;
begin
  if p_days is null or p_days not between 1 and 14 then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock_shared(hashtext(u::text), today - date '2000-01-01');
  cursor_time := clock_timestamp();
  return (
    with tasks as (
      select t.id, t.status, t.title, t.goal, t.updated_at, t.planned_at, t.due_at,
             fm_private.group_plan_day(t.planned_at) planned_day, fm_private.group_plan_day(t.due_at) due_day
      from public.fm_tasks t where t.user_id = u and (t.status = 'open' or (t.status = 'done' and t.updated_at > p_updated_since))
    ), placements as (
      select p.id, p.task_id, p.placed_at, p.created_at, p.updated_at, p.outcome, s.title, s.minutes, s.done_at
      from public.fm_placements p left join public.fm_task_steps s
        on s.id = p.step_id and s.task_id = p.task_id and s.user_id = u
      where p.user_id = u and p.plan_date = today
    ), work as (
      select t.id, sum(s.minutes) minutes, (array_agg(s.title order by s.position, s.id))[1] step
      from tasks t join public.fm_task_steps s on s.task_id = t.id and s.user_id = u and s.done_at is null
      where t.planned_day between today and today + p_days - 1 or t.due_day between today and today + p_days - 1
      group by t.id
    ), items(task_id, id, section, changed, reason, detail) as (
      select p.task_id, p.id::text, 'timed', p.updated_at,
        case when p.outcome = 'done' or p.done_at is not null then 'completed'
             when p.outcome <> 'pending' or p.title is null then 'rescheduled' end,
        jsonb_build_object('start', p.placed_at, 'end', p.placed_at + make_interval(mins => p.minutes), 'step', p.title)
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
        jsonb_build_object('date', a.plan_date, 'minutes', a.minutes)
      from public.fm_day_assignments a join tasks t on t.id = a.task_id
      left join (select min(created_at) first_at from placements) f on a.plan_date = today
      where a.user_id = u and a.plan_date between today and today + p_days - 1
      union all
      select t.id, 'deadline:' || t.id, 'deadlines', t.updated_at, null,
        jsonb_build_object('due_at', t.due_at, 'remaining_minutes', coalesce(w.minutes, 25), 'next_step', w.step)
      from tasks t left join work w on w.id = t.id where t.due_day between today and today + p_days - 1
    ), changes as (
      select i.task_id, i.id, i.section,
        case when i.reason = 'rescheduled' then i.changed else greatest(i.changed, t.updated_at) end updated_at,
        case when t.status = 'done' then 'completed' else i.reason end reason,
        i.detail || jsonb_build_object('title', t.title, 'goal', t.goal) detail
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
    select jsonb_build_object('server_time', cursor_time,
      'computed_at', (select schedule_computed_at from public.fm_profiles where user_id = u),
      'timed', coalesce(jsonb_agg(item order by item->>'start', item->>'id') filter (where bucket = 'timed'), '[]'),
      'by_day', coalesce(jsonb_agg(item order by item->>'date', item->>'id') filter (where bucket = 'by_day'), '[]'),
      'deadlines', coalesce(jsonb_agg(item order by item->>'due_at', item->>'id') filter (where bucket = 'deadlines'), '[]'),
      'removed', coalesce(jsonb_agg(item order by item->>'id') filter (where bucket = 'removed'), '[]'))
    from results
  );
end
$$;
revoke all on function public.fm_mcp_schedule(text, int, timestamptz), public.fm_mcp_tasks(text, timestamptz) from public, anon, authenticated;
grant execute on function public.fm_mcp_schedule(text, int, timestamptz), public.fm_mcp_tasks(text, timestamptz) to anon, authenticated;

commit;
