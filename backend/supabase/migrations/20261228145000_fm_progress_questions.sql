begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace view public.fm_action_history with (security_invoker = true) as
  with samples as (
    select r.event_id as id, r.task_id, r.action_id, r.at, r.kind, r.reason, r.place_kind, null::int as active_seconds
    from public.fm_action_reactions r
    union all
    select f.id, f.task_id, coalesce(f.node_id, f.step_id, f.task_id), f.started_at,
      case when f.end_reason = 'action_done' and action.done_at is not null then 'completed' else 'started' end,
      null, f.place_kind, greatest(0, floor(extract(epoch from f.ended_at - f.started_at))::int - coalesce(f.paused_seconds, 0))
    from public.fm_focus_sessions f
    left join public.fm_task_nodes action on action.id = coalesce(f.node_id, f.step_id)
      and action.task_id = f.task_id and action.is_action
    where f.end_reason is distinct from 'abandoned'
  )
  select s.*,
    case greatest(n.demand_cognitive, n.demand_physical)
      when 3 then 'heavy' when 2 then 'normal' when 1 then 'light' else coalesce(ph.load, t.load)
    end as load, t.due_at is null as undated
  from samples s
  join public.fm_tasks t on t.id = s.task_id
  left join public.fm_task_nodes n on n.id = s.action_id and n.task_id = t.id
  left join public.fm_task_steps st on st.id = s.action_id and st.task_id = t.id
  left join public.fm_task_phases ph on ph.id = st.phase_id
  union all
  select n.id, n.task_id, n.id, n.done_at, 'completed', null, null, null, t.load, true
  from public.fm_task_nodes n join public.fm_tasks t on t.id = n.task_id
  where n.is_action and n.archived_at is null and n.done_at > now() - interval '90 days'
    and t.due_at is null;

alter table public.fm_day_outlooks add column offered_question text
  check (offered_question ~ '^shortage-[0-9a-f-]{1,80}$');

create table public.fm_progress_questions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  plan_date date not null,
  task_id uuid references public.fm_tasks(id) on delete set null,
  action_id uuid references public.fm_task_nodes(id) on delete set null,
  task_updated_at timestamptz not null,
  question_id text not null check (question_id ~ '^progress-[0-9a-f-]{1,80}$'),
  criterion text not null check (criterion in ('a', 'b')),
  asked_state text not null check (asked_state in ('not_started', 'in_progress', 'blocked', 'unknown')),
  asked_at timestamptz not null default clock_timestamp(),
  answer text check (answer in ('done', 'not_yet', 'breakdown')),
  answered_at timestamptz,
  option_hash text check (option_hash ~ '^[0-9a-f]{64}$'),
  primary key (user_id, plan_date),
  unique (user_id, question_id),
  check ((answer is null) = (answered_at is null) and (answer is null) = (option_hash is null))
);
create index fm_progress_questions_task on public.fm_progress_questions(task_id);
create index fm_progress_questions_action on public.fm_progress_questions(action_id, user_id, plan_date desc);
alter table public.fm_progress_questions enable row level security;
revoke all on public.fm_progress_questions from public, anon, authenticated;
grant select, insert (plan_date, task_id, action_id, task_updated_at, question_id, criterion, asked_state)
  on public.fm_progress_questions to authenticated;
create policy fm_progress_questions_own on public.fm_progress_questions for select to authenticated
  using (user_id = (select auth.uid()));
create policy fm_progress_questions_ask on public.fm_progress_questions for insert to authenticated
  with check (user_id = (select auth.uid()) and answer is null);

create function fm_private.check_progress_question() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  if viewer is null or new.user_id <> viewer or new.plan_date <> fm_private.group_plan_day(now())
    or new.question_id <> 'progress-' || new.action_id::text || '-' || new.plan_date::text
    or not exists (select from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id
      where t.user_id = viewer and t.id = new.task_id and t.status = 'open' and t.completed_at is null
        and t.updated_at = new.task_updated_at and n.user_id = viewer and n.id = new.action_id
        and n.is_action and n.archived_at is null and n.done_at is null)
    then return null; end if;
  if new.asked_state = (select q.asked_state from public.fm_progress_questions q
    where q.user_id = viewer and q.action_id = new.action_id order by q.plan_date desc limit 1)
    then return null; end if;
  return new;
end $$;
revoke all on function fm_private.check_progress_question() from public, anon, authenticated;
create trigger fm_check_progress_question before insert on public.fm_progress_questions
  for each row execute function fm_private.check_progress_question();

create function public.fm_record_day_decision(
  p_plan_date date, p_now timestamptz, p_placements jsonb, p_assignments jsonb, p_outlooks jsonb, p_question jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  target uuid := p_question->>'task_id';
  stamp timestamptz := p_question->>'task_updated_at';
begin
  perform public.fm_record_day_decision(p_plan_date, p_now, p_placements, p_assignments, p_outlooks);
  if p_question->>'topic' = 'shortage' then
    update public.fm_day_outlooks set offered_question = p_question->>'id'
      where user_id = (select auth.uid()) and task_id = target and plan_date = p_plan_date and task_updated_at = stamp;
    return found;
  end if;
  if p_question->>'topic' = 'progress' then
    insert into public.fm_progress_questions (plan_date, task_id, action_id, task_updated_at, question_id, criterion, asked_state)
      values (p_plan_date, target, (p_question->>'action_id')::uuid, stamp, p_question->>'id',
        p_question->>'criterion', p_question->>'asked_state')
      on conflict do nothing;
    return found;
  end if;
  return false;
end $$;

create function public.fm_answer_day_question(p_id text, p_hash text, p_progress_answer text, p_plan_date date)
returns text language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  q public.fm_progress_questions%rowtype;
  stamp timestamptz := clock_timestamp();
begin
  if viewer is null then raise insufficient_privilege; end if;
  select * into q from public.fm_progress_questions
    where user_id = viewer and question_id = p_id and plan_date = p_plan_date for update;
  if not found or p_progress_answer is null or p_progress_answer not in ('done', 'not_yet', 'breakdown') then
    return 'conflict';
  end if;
  if q.answer is not null then
    return case when q.answer = p_progress_answer and q.option_hash = p_hash then 'replayed' else 'conflict' end;
  end if;
  if p_plan_date <> fm_private.group_plan_day(stamp) then return 'conflict'; end if;
  perform 1 from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id
    where t.user_id = viewer and t.id = q.task_id and t.status = 'open' and t.completed_at is null
      and t.updated_at = q.task_updated_at and n.user_id = viewer and n.id = q.action_id
      and n.is_action and n.done_at is null and n.archived_at is null for update of t, n;
  if not found then return 'conflict'; end if;
  if p_progress_answer = 'done' then
    perform public.fm_set_node_done(q.action_id, stamp, p_plan_date);
    if not found then raise sqlstate 'PT409' using message = 'action changed'; end if;
  end if;
  update public.fm_progress_questions set answer = p_progress_answer, answered_at = stamp, option_hash = p_hash
    where user_id = viewer and plan_date = p_plan_date;
  return 'applied';
end $$;

revoke all on function public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb,jsonb),
  public.fm_answer_day_question(text,text,text,date) from public, anon;
grant execute on function public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb,jsonb),
  public.fm_answer_day_question(text,text,text,date) to authenticated;

commit;
