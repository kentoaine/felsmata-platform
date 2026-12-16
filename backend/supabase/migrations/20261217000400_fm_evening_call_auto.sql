-- 以前の夜の時刻は本人の指定と既定を区別できない。既存の指定・停止を保ち、新規はおまかせにする。
alter table public.fm_profiles add column evening_call_auto boolean not null default false;
alter table public.fm_profiles alter column evening_call_auto set default true;
