begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table public.fm_action_reactions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  event_id uuid not null,
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  action_id uuid not null,
  kind text not null check (kind in ('started', 'not_now', 'lighter')),
  reason text check (reason in ('no_time', 'wrong_place', 'not_feeling')),
  planned_minutes integer not null check (planned_minutes between 1 and 180),
  at timestamptz not null,
  place_kind text check (place_kind in ('home', 'work', 'away', 'other')),
  primary key (user_id, event_id)
);
create index fm_action_reactions_expiry on public.fm_action_reactions (at);
create index fm_action_reactions_history on public.fm_action_reactions (user_id, at desc);
create index fm_action_reactions_task on public.fm_action_reactions (task_id);
alter table public.fm_action_reactions enable row level security;
revoke all on public.fm_action_reactions from public, anon, authenticated, service_role;
grant select on public.fm_action_reactions to authenticated;
create policy own_reactions on public.fm_action_reactions for select to authenticated
  using (user_id = (select auth.uid()) and at > now() - interval '90 days');

create function public.fm_record_action_reaction(
  p_event_id uuid, p_action_id uuid, p_task_id uuid, p_kind text, p_reason text, p_planned_minutes int, p_at timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  if viewer is null then return false; end if;
  if exists (select from public.fm_action_reactions where user_id = viewer and event_id = p_event_id) then return true; end if;
  if p_at <= now() - interval '90 days' or p_at > now() + interval '5 minutes' then return false; end if;
  if not exists (
    select from public.fm_tasks t where t.user_id = viewer and t.id = p_task_id
      and (exists (select from public.fm_task_nodes n where n.task_id = t.id and n.id = p_action_id and n.is_action)
        or (t.id = p_action_id and not exists (select from public.fm_task_nodes n where n.task_id = t.id)))
  ) then return false; end if;
  insert into public.fm_action_reactions(user_id, event_id, action_id, task_id, kind, reason, planned_minutes, at, place_kind)
    values (viewer, p_event_id, p_action_id, p_task_id, p_kind, p_reason, p_planned_minutes, p_at,
      (select p.place_kind from public.fm_placements p
        where p.user_id = viewer and p.task_id = p_task_id and p.step_id = p_action_id and p.outcome <> 'dropped'
          and p.placed_at between p_at - interval '5 minutes' and p_at + interval '5 minutes'
        order by abs(extract(epoch from p.placed_at - p_at)), p.id limit 1))
    on conflict (user_id, event_id) do nothing;
  return true;
end;
$$;
revoke all on function public.fm_record_action_reaction(uuid,uuid,uuid,text,text,int,timestamptz) from public, anon, service_role;
grant execute on function public.fm_record_action_reaction(uuid,uuid,uuid,text,text,int,timestamptz) to authenticated;

create function public.fm_expire_action_reactions() returns void
language sql security definer set search_path = '' as $$
  delete from public.fm_action_reactions where at <= now() - interval '90 days';
$$;
revoke all on function public.fm_expire_action_reactions() from public, anon, authenticated;
grant execute on function public.fm_expire_action_reactions() to service_role;

create view public.fm_action_history with (security_invoker = true) as
  with samples as (
    select r.event_id as id, r.task_id, r.action_id, r.at, r.kind, r.reason, r.place_kind, null::int as active_seconds
    from public.fm_action_reactions r
    union all
    select f.id, f.task_id, coalesce(f.node_id, f.step_id, f.task_id), f.started_at,
      case when f.completed or f.end_reason in ('action_done', 'timer_done') then 'completed' else 'started' end,
      null, f.place_kind, greatest(0, floor(extract(epoch from f.ended_at - f.started_at))::int - coalesce(f.paused_seconds, 0))
    from public.fm_focus_sessions f where f.end_reason is distinct from 'abandoned'
  )
  select s.*,
    case greatest(n.demand_cognitive, n.demand_physical)
      when 3 then 'heavy' when 2 then 'normal' when 1 then 'light' else coalesce(ph.load, t.load)
    end as load
  from samples s
  join public.fm_tasks t on t.id = s.task_id
  left join public.fm_task_nodes n on n.id = s.action_id and n.task_id = t.id
  left join public.fm_task_steps st on st.id = s.action_id and st.task_id = t.id
  left join public.fm_task_phases ph on ph.id = st.phase_id;
revoke all on public.fm_action_history from public, anon, authenticated, service_role;
grant select on public.fm_action_history to authenticated;

commit;
