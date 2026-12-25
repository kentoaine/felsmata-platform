begin;
insert into auth.users values (md5('ring-on')::uuid), (md5('ring-off')::uuid), (md5('ring-new')::uuid);
insert into public.fm_profiles (user_id, onboarded_at, ring_for_calls)
  values (md5('ring-on')::uuid, now(), true), (md5('ring-off')::uuid, now(), false);

set local role fm_migrator;
\ir ../migrations/20261225031410_fm_ring_for_calls_opt_in.sql
reset role;
do $$ begin
  if not exists (select from public.fm_profiles where user_id = md5('ring-on')::uuid and ring_for_calls)
    or not exists (select from public.fm_profiles where user_id = md5('ring-off')::uuid and not ring_for_calls)
    then raise exception '既定値の変更で本人の着信設定が変わった'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', md5('ring-new')::uuid::text, true);
insert into public.fm_profiles (user_id) values (auth.uid());
do $$ begin
  update public.fm_profiles set ai_consent_version = 'ai-v2', ai_consent_at = now();
  if not exists (select from public.fm_profiles where onboarded_at is null and not ring_for_calls)
    then raise exception 'AI 同意だけで自動着信が有効になった'; end if;
  update public.fm_profiles set onboarded_at = now();
  if not exists (select from public.fm_profiles where onboarded_at is not null and not ring_for_calls)
    then raise exception '初回設定の完了だけで自動着信が有効になった'; end if;
  update public.fm_profiles set ring_for_calls = true;
  if not exists (select from public.fm_profiles where ring_for_calls)
    then raise exception '本人が自動着信を有効にできない'; end if;
end $$;
rollback;
select 'ring for calls ok' as result;
