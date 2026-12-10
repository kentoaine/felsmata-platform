begin;

-- 承認した同意の文言の版。文言と版は未決（U3）なので空で作り、ここでは行を入れない。
-- 承認したら管理者の権限で入れる: insert into fm_private.share_policy_versions values ('<版>', now());
-- 範囲の行は版を外部キーで結ばないので、承認を取り消しても既存の同意の行は消えず、書き換わらない。
create table fm_private.share_policy_versions (
  -- API の policyVersion（1〜256 字）と同じ長さで、前後に空白・タブ・改行を持たない。
  version text primary key
    check (char_length(version) between 1 and 256 and version = btrim(version, E' \t\r\n')),
  approved_at timestamptz not null
);
alter table fm_private.share_policy_versions enable row level security;
revoke all on fm_private.share_policy_versions from public, anon, authenticated;

-- グループに見せる範囲。行が無いときは非公開として扱い、参加しただけでは行を作らない。
-- 点数・段階の値はここに入れない。policy_version は、共有を始めた時点で承認されていた版。
create table public.fm_group_share_preferences (
  group_id uuid not null references public.fm_group_groups on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  scope text not null default 'hidden' check (scope in ('hidden', 'overall', 'axes')),
  policy_version text,
  confirmed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (group_id, user_id),
  constraint fm_group_share_consent check (
    (scope = 'hidden') = (policy_version is null) and (scope = 'hidden') = (confirmed_at is null)
  )
);
create index fm_group_share_preferences_user on public.fm_group_share_preferences (user_id);

alter table public.fm_group_share_preferences enable row level security;
revoke all on public.fm_group_share_preferences from public, anon, authenticated;
grant select on public.fm_group_share_preferences to authenticated;
create policy own_read on public.fm_group_share_preferences for select to authenticated
  using (user_id = (select fm_private.group_user_id()));

-- 計画日。深夜（朝4時まで）は前日として扱う。backend/rhythm の planDateFor と、iOS の planDay と同じ区切り。
create function fm_private.group_plan_day(p_at timestamptz) returns date
language sql immutable set search_path = '' as $$
  select ((p_at at time zone 'Asia/Tokyo') - interval '4 hours')::date
$$;

create function public.fm_group_condition_shares(p_group_id uuid)
returns table (user_id uuid, state text, level text, sleep_band text, schedule_band text, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  today date := fm_private.group_plan_day(now());
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  return query
    select m.user_id,
      case when p.scope is null or p.scope = 'hidden' then 'hidden'
        when d.day is null then 'waiting' else 'shared' end,
      d.level,
      case when p.scope = 'axes' then d.sleep_band end,
      case when p.scope = 'axes' then d.schedule_band end,
      d.updated_at
    from public.fm_group_memberships m
    left join public.fm_group_share_preferences p on p.group_id = m.group_id and p.user_id = m.user_id
    -- updated_at は本人が直接書ける。有限でない・未来の時刻の行は、記録の無い日（waiting）として扱う。
    -- updated_at は API（Worker）の時計で書かれるので、DB の時計との差を 5 分まで許す。
    left join public.fm_condition_daily d
      on p.scope in ('overall', 'axes') and d.user_id = m.user_id and d.day = today
        and isfinite(d.updated_at) and d.updated_at <= now() + interval '5 minutes'
    where m.group_id = p_group_id and m.status = 'active'
    order by m.user_id;
end $$;

-- 非公開への変更はいつでも通す。行が無ければ既に非公開なので何もしない。
-- 共有を始められるのは、承認した版（fm_private.share_policy_versions）を渡したときだけ。未承認は FMC01 で断る。
-- 版は所属を確かめてから調べ、グループ外の人には版が承認済みかどうかを返さない。
create function public.fm_group_set_share(p_group_id uuid, p_scope text, p_policy_version text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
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
  -- 脱退・取り外し・停止（グループの行を更新する）と直列にし、消した直後に同意が書き戻らないようにする。
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  if not exists (select from fm_private.share_policy_versions v where v.version = p_policy_version) then
    raise exception 'consent version not approved' using errcode = 'FMC01';
  end if;
  insert into public.fm_group_share_preferences (group_id, user_id, scope, policy_version, confirmed_at)
    values (p_group_id, actor, p_scope, p_policy_version, now())
    on conflict (group_id, user_id) do update set scope = excluded.scope,
      policy_version = excluded.policy_version, confirmed_at = excluded.confirmed_at, updated_at = now();
end $$;

create function public.fm_group_hide_all_shares() returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  update public.fm_group_share_preferences
    set scope = 'hidden', policy_version = null, confirmed_at = null, updated_at = now()
    where user_id = actor and scope <> 'hidden';
end $$;

-- 残った同意が再参加で生き返らないよう、所属が外れたら・グループが止まったら行を消す。
create function fm_private.remove_share_preference() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.fm_group_share_preferences where group_id = old.group_id and user_id = old.user_id;
  return new;
end $$;
create trigger fm_group_remove_share before update of status on public.fm_group_memberships
  for each row when (old.status = 'active' and new.status <> 'active') execute function fm_private.remove_share_preference();
create function fm_private.remove_group_shares() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.fm_group_share_preferences where group_id = new.id;
  return new;
end $$;
create trigger fm_group_stopped_shares after update of status on public.fm_group_groups for each row
  when (old.status <> new.status and new.status = 'stopped') execute function fm_private.remove_group_shares();

revoke all on function fm_private.group_plan_day(timestamptz), fm_private.remove_share_preference(),
  fm_private.remove_group_shares() from public, anon, authenticated;
revoke all on function public.fm_group_condition_shares(uuid), public.fm_group_set_share(uuid, text, text),
  public.fm_group_hide_all_shares() from public, anon;
grant execute on function public.fm_group_condition_shares(uuid), public.fm_group_set_share(uuid, text, text),
  public.fm_group_hide_all_shares() to authenticated;

commit;
