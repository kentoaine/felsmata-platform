begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_placements
  add column part_index integer not null default 1 check (part_index > 0),
  add column planned_minutes integer not null default 25 check (planned_minutes between 1 and 180),
  add column agreed boolean not null default false;
drop index public.fm_placements_step_date;
create unique index fm_placements_step_date on public.fm_placements(user_id, step_id, plan_date, part_index, agreed)
  where step_id is not null;

create function fm_private.discard_place_name() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.place_name := null;
  return new;
end
$$;
revoke all on function fm_private.discard_place_name() from public, anon, authenticated;
create trigger fm_placements_no_place_name before insert or update on public.fm_placements
  for each row when (new.place_name is not null) execute function fm_private.discard_place_name();
create trigger fm_focus_sessions_no_place_name before insert or update on public.fm_focus_sessions
  for each row when (new.place_name is not null) execute function fm_private.discard_place_name();
create trigger fm_place_prompts_no_place_name before insert or update on public.fm_place_prompts
  for each row when (new.place_name is not null) execute function fm_private.discard_place_name();

create or replace function public.fm_record_placements(p_plan_date date, p_now timestamptz, p_placements jsonb) returns void
language sql security invoker set search_path = '' as $$
  select pg_advisory_xact_lock(hashtext(auth.uid()::text), p_plan_date - date '2000-01-01');

  insert into public.fm_placements as f
    (plan_date, task_id, step_id, part_index, planned_minutes, agreed, load, placed_at, place_kind)
  select p_plan_date, t.id, s.id, coalesce(p.part_index, 1), coalesce(p.planned_minutes, 25),
         coalesce(p.agreed, t.planned_at = p.placed_at, false), p.load, p.placed_at, p.place_kind
  from jsonb_to_recordset(p_placements) p(
    task_id uuid, step_id uuid, part_index int, planned_minutes int, agreed boolean,
    load text, placed_at timestamptz, place_kind text
  )
  join public.fm_task_steps s on s.id = p.step_id and s.task_id = p.task_id
  join public.fm_tasks t on t.id = s.task_id
  where s.done_at is null and t.status = 'open'
  order by t.id, s.id, p.part_index for share of t, s
  on conflict (user_id, step_id, plan_date, part_index, agreed) where step_id is not null do update
    set placed_at = excluded.placed_at, load = excluded.load, outcome = 'pending', place_kind = excluded.place_kind,
        planned_minutes = excluded.planned_minutes
    where f.outcome in ('pending','dropped');

  update public.fm_placements f set outcome = 'dropped' from public.fm_tasks t
  where t.id = f.task_id and f.user_id = (select auth.uid()) and f.plan_date = p_plan_date and f.outcome = 'pending'
    and (not f.agreed or f.placed_at > p_now)
    and not exists (
      select from jsonb_to_recordset(p_placements) p(task_id uuid, step_id uuid, part_index int, agreed boolean, placed_at timestamptz)
      where coalesce(p.agreed, t.planned_at = p.placed_at, false) = f.agreed
        and p.step_id = f.step_id and p.task_id = f.task_id and coalesce(p.part_index, 1) = f.part_index
    );
$$;

create type public.fm_action_start as (action_id uuid, starts_at timestamptz);
revoke all on type public.fm_action_start from public, anon;
grant usage on type public.fm_action_start to authenticated;

alter table public.fm_day_assignments
  add column actions public.fm_action_start[] not null default '{}',
  drop constraint fm_day_assignments_action_count_check,
  add constraint fm_day_assignments_action_count_check check (action_count >= 0);

create or replace function public.fm_replace_day_assignments(
  p_plan_date date, p_assignments jsonb, p_now timestamptz, p_placements jsonb
) returns void
language sql security invoker set search_path = '' as $$
  select public.fm_record_placements(p_plan_date, p_now, p_placements);

  insert into public.fm_day_assignments as a (task_id, plan_date, action_count, minutes, actions)
    select t.id, x.plan_date, x.action_count, coalesce(x.minutes, x.action_count * 25), coalesce(x.actions, '{}')
    from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date, action_count int, minutes int, actions public.fm_action_start[])
    join public.fm_tasks t on t.id = x.task_id and t.status = 'open'
    where x.plan_date > p_plan_date
    order by t.id, x.plan_date for share of t
  on conflict (user_id, task_id, plan_date) do update
    set status = 'active', action_count = excluded.action_count, minutes = excluded.minutes,
        actions = excluded.actions, updated_at = clock_timestamp()
    where a.status <> 'active' or a.minutes <> excluded.minutes or a.action_count is distinct from excluded.action_count
      or a.actions is distinct from excluded.actions;

  update public.fm_day_assignments a set status = 'dropped', updated_at = clock_timestamp()
  where a.user_id = (select auth.uid()) and a.status = 'active' and a.plan_date > p_plan_date
    and not exists (select from jsonb_to_recordset(p_assignments) x(task_id uuid, plan_date date)
                    where x.task_id = a.task_id and x.plan_date = a.plan_date);
  delete from public.fm_day_assignments where user_id = (select auth.uid())
    and (plan_date < p_plan_date or (status = 'dropped' and updated_at < now() - interval '14 days'));
$$;

create table public.fm_day_outlooks (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  plan_date date not null,
  task_updated_at timestamptz not null,
  remaining_actions integer not null check (remaining_actions > 0),
  remaining_minutes integer not null check (remaining_minutes > 0),
  today_minutes integer not null check (today_minutes >= 0),
  shortage_minutes integer not null check (shortage_minutes >= 0),
  outlook text not null check (outlook in ('ok','tight','short','overdue','unknown')),
  estimated boolean not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, task_id)
);
create index fm_day_outlooks_task on public.fm_day_outlooks(task_id);
alter table public.fm_day_outlooks enable row level security;
revoke all on public.fm_day_outlooks from public, anon, authenticated;
grant select, insert, update, delete on public.fm_day_outlooks to authenticated;
create policy fm_day_outlooks_own on public.fm_day_outlooks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy fm_day_outlooks_own_task on public.fm_day_outlooks as restrictive for all to authenticated
  using (true) with check (exists (select from public.fm_tasks t where t.id = fm_day_outlooks.task_id));

create function public.fm_record_day_decision(
  p_plan_date date, p_now timestamptz, p_placements jsonb, p_assignments jsonb, p_outlooks jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_assignments is null then
    perform public.fm_record_placements(p_plan_date, p_now, p_placements);
  else
    perform public.fm_replace_day_assignments(p_plan_date, p_assignments, p_now, p_placements);
  end if;
  insert into public.fm_day_outlooks as o
    (task_id, plan_date, task_updated_at, remaining_actions, remaining_minutes, today_minutes, shortage_minutes, outlook, estimated)
    select t.id, p_plan_date, t.updated_at, x.remaining_actions, x.remaining_minutes, x.today_minutes, x.shortage_minutes, x.outlook, x.estimated
    from jsonb_to_recordset(p_outlooks) x(task_id uuid, task_updated_at timestamptz, remaining_actions int, remaining_minutes int,
      today_minutes int, shortage_minutes int, outlook text, estimated boolean)
    join public.fm_tasks t on t.id = x.task_id and t.status = 'open' and t.due_at is not null
    where x.task_updated_at is null or x.task_updated_at = t.updated_at
    order by t.id for share of t
  on conflict (user_id, task_id) do update
    set plan_date = excluded.plan_date, task_updated_at = excluded.task_updated_at, remaining_actions = excluded.remaining_actions,
        remaining_minutes = excluded.remaining_minutes, today_minutes = excluded.today_minutes,
        shortage_minutes = excluded.shortage_minutes, outlook = excluded.outlook, estimated = excluded.estimated,
        updated_at = clock_timestamp()
    where o.plan_date <= excluded.plan_date and
      (o.plan_date, o.task_updated_at, o.remaining_actions, o.remaining_minutes, o.today_minutes, o.shortage_minutes, o.outlook, o.estimated)
      is distinct from (excluded.plan_date, excluded.task_updated_at, excluded.remaining_actions, excluded.remaining_minutes,
          excluded.today_minutes, excluded.shortage_minutes, excluded.outlook, excluded.estimated);

  delete from public.fm_day_outlooks o where o.user_id = (select auth.uid()) and o.plan_date <= p_plan_date
    and not exists (select from jsonb_to_recordset(p_outlooks) x(task_id uuid) where x.task_id = o.task_id);
end
$$;
revoke all on function public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb) from public, anon;
grant execute on function public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb) to authenticated;
commit;
