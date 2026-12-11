begin;

-- 承認した版ごとに、チームへ見せてよい範囲を DB でも決める。構造だけを足し、版の行は入れない。
-- 既存の行・既存の insert は、既定の ['overall','axes'] のままで今までと変わらない。
-- 列の追加は承認時刻のトリガー（行が変わったときだけ打ち直す）を起こさない。
-- 注意: scopes を UPDATE すると承認時刻が打ち直され、その版の同意は全員もう一度が要る。
alter table fm_private.share_policy_versions
  add column scopes text[] not null default array['overall', 'axes']
  check (cardinality(scopes) >= 1 and scopes <@ array['overall', 'axes']);

-- 軸の段階は、本人が 'axes' を選び、同意した版が 'axes' を許すときだけ返す。
create or replace function public.fm_group_condition_shares(p_group_id uuid)
returns table (user_id uuid, state text, level text, sleep_band text, schedule_band text, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  today date := fm_private.group_plan_day(now());
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  return query
    select m.user_id,
      case when v.version is null then 'hidden' when d.day is null then 'waiting' else 'shared' end,
      d.level,
      case when p.scope = 'axes' and 'axes' = any(v.scopes) then d.sleep_band end,
      case when p.scope = 'axes' and 'axes' = any(v.scopes) then d.schedule_band end,
      case when d.day is not null then least(d.updated_at, now()) end
    from public.fm_group_memberships m
    left join public.fm_group_share_preferences p on p.group_id = m.group_id and p.user_id = m.user_id
    left join fm_private.share_policy_versions v
      on v.version = p.policy_version and p.confirmed_at >= v.approved_at
    left join public.fm_condition_daily d
      on v.version is not null and d.user_id = m.user_id and d.day = today
        and isfinite(d.updated_at) and d.updated_at <= now() + interval '5 minutes'
    where m.group_id = p_group_id and m.status = 'active'
    order by m.user_id;
end $$;

-- 001300 からの変更は1つ。版の行を for share で読んだあと、その版が許さない範囲は FMC02 で断る。
-- 版が無いときは今までどおり FMC01。非公開への変更は版を見ずに通す。
create or replace function public.fm_group_set_share(p_group_id uuid, p_scope text, p_policy_version text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  allowed text[];
begin
  if actor is null then raise insufficient_privilege; end if;
  if p_scope is null or p_scope not in ('hidden', 'overall', 'axes') then raise invalid_parameter_value; end if;
  if p_scope = 'hidden' then
    update public.fm_group_share_preferences
      set scope = 'hidden', policy_version = null, confirmed_at = null, updated_at = now()
      where group_id = p_group_id and user_id = actor;
    return;
  end if;
  if p_policy_version is null then raise invalid_parameter_value; end if;
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  select v.scopes into allowed from fm_private.share_policy_versions v where v.version = p_policy_version for share;
  if not found then
    raise exception 'consent version not approved' using errcode = 'FMC01';
  end if;
  if not (p_scope = any(allowed)) then
    raise exception 'share scope not allowed by the consent version' using errcode = 'FMC02';
  end if;
  insert into public.fm_group_share_preferences (group_id, user_id, scope, policy_version, confirmed_at)
    values (p_group_id, actor, p_scope, p_policy_version, clock_timestamp())
    on conflict (group_id, user_id) do update set scope = excluded.scope,
      policy_version = excluded.policy_version, confirmed_at = excluded.confirmed_at, updated_at = now();
end $$;

commit;
