-- 通話の種類の制約を付け直して、候補を確認する intake を許可する。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_calls drop constraint fm_calls_kind_check;
alter table public.fm_calls
  add constraint fm_calls_kind_check check (kind in ('morning', 'evening', 'checkin', 'nudge', 'manual', 'intake')),
  add column offers jsonb not null default '[]'::jsonb check (jsonb_typeof(offers) = 'array'),
  add column offer_revision integer not null default 0 check (offer_revision >= 0);

commit;
