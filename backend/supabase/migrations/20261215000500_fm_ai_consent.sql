alter table public.fm_profiles
  add column ai_consent_version text,
  add column ai_consent_at timestamptz,
  add constraint fm_ai_consent_pair check (
    (ai_consent_version is null and ai_consent_at is null)
    or (ai_consent_version is not null and ai_consent_at is not null and isfinite(ai_consent_at))
  );
