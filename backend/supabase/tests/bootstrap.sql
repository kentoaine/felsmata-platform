-- 手元の PostgreSQL を Supabase に似せるための最小限の準備。本番には流さない。
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema extensions;
-- vector は superuser で準備し、本番と同じマイグレーションは権限を絞った fm_migrator で流す。
create extension if not exists vector with schema extensions;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as
  $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated;

create role fm_migrator login nosuperuser nobypassrls;
grant create on database postgres to fm_migrator;
grant usage, create on schema public, extensions to fm_migrator;
grant usage on schema auth to fm_migrator;
grant select, references on auth.users to fm_migrator;
alter default privileges for role fm_migrator in schema public grant all on tables to anon, authenticated;
