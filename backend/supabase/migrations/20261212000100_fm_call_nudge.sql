-- 通話で合意した開始時刻の5分後になっても集中が始まっていないときにかける電話（nudge）を、通話の種類に足す。
alter table public.fm_calls drop constraint fm_calls_kind_check;
alter table public.fm_calls add constraint fm_calls_kind_check
  check (kind in ('morning', 'evening', 'checkin', 'nudge', 'manual'));
