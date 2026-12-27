begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_calls add column summary_from_approval boolean not null default false;

commit;
