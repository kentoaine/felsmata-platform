-- 既存の利用者もおまかせにする。停止中（morning_call_minutes が null）の電話は再開しない。
alter table public.fm_profiles add column morning_call_auto boolean not null default true;
