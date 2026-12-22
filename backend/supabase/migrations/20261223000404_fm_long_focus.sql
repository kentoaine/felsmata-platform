begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_focus_sessions
  drop constraint fm_focus_sessions_planned_minutes_check,
  add constraint fm_focus_sessions_planned_minutes_check check (planned_minutes between 1 and 180);

commit;
