begin;

-- 同意の版の取り下げは、fm_private.share_policy_versions から行を消すことで行う。
-- 取り下げた版で始まった共有は止める（U3）。範囲の行は消さずに残し、読み出しで非公開として扱う。
-- 本人が承認済みの版でもう一度選ぶと、その版で共有が戻る。
-- 同意が有効なのは、範囲の行の confirmed_at がその版の approved_at 以降のときだけ。
-- 取り下げた版を同じ名前で承認し直すと approved_at が新しくなり、古い同意は無効のまま残る。

-- approved_at は承認する人が書かず、DB が承認した時刻に固定する。過去の時刻を書いて入れ直すと、
-- 取り下げ前の同意が confirmed_at >= approved_at を満たして生き返るため。
-- UPDATE では、行が少しでも変わったら（approved_at だけでなく version の付け替えも）承認し直しとして固定する。
-- version を取り下げた版の名前に付け替えたときも、その名前の古い同意を生き返らせないため。
-- 固定で有効な同意が無効になる向き（本人がもう一度同意するまで非公開）は安全側で、生き返る向きは起こさない。
-- 値の変わらない UPDATE だけは元の時刻を残し、有効な同意を理由なく止めない。
create function fm_private.stamp_policy_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new is distinct from old then
    new.approved_at := clock_timestamp();
  end if;
  return new;
end $$;
create trigger fm_share_policy_approved_at before insert or update on fm_private.share_policy_versions
  for each row execute function fm_private.stamp_policy_approval();
revoke all on function fm_private.stamp_policy_approval() from public, anon, authenticated;

-- 返す updated_at は DB の今を超えない（5 分先までの時計の差は通すが、最終更新を未来に見せない）。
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
      case when p.scope = 'axes' then d.sleep_band end,
      case when p.scope = 'axes' then d.schedule_band end,
      case when d.day is not null then least(d.updated_at, now()) end
    from public.fm_group_memberships m
    left join public.fm_group_share_preferences p on p.group_id = m.group_id and p.user_id = m.user_id
    -- 非公開の行は版を持たないので、ここで結べるのは共有中で、版が取り下げられておらず、
    -- 今の承認より後に同意した行だけ。
    left join fm_private.share_policy_versions v
      on v.version = p.policy_version and p.confirmed_at >= v.approved_at
    -- updated_at は本人が直接書ける。有限でない・未来の時刻の行は、記録の無い日（waiting）として扱う。
    -- updated_at は API（Worker）の時計で書かれるので、DB の時計との差を 5 分まで許す。
    left join public.fm_condition_daily d
      on v.version is not null and d.user_id = m.user_id and d.day = today
        and isfinite(d.updated_at) and d.updated_at <= now() + interval '5 minutes'
    where m.group_id = p_group_id and m.status = 'active'
    order by m.user_id;
end $$;

-- 000500 からの変更は2つ。版の行を for share で読み、取り下げ（行の削除）と直列にし、
-- 取り下げの確定より後に、取り下げた版で共有が始まらないようにする。所属の確認は版より先のまま。
-- confirmed_at はロックを取ったあとの clock_timestamp() にする。now()（トランザクションの開始時刻）だと、
-- ロックを待つあいだに承認し直された版で confirmed_at < approved_at になり、成功しても共有されない。
create or replace function public.fm_group_set_share(p_group_id uuid, p_scope text, p_policy_version text) returns void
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
  perform from fm_private.share_policy_versions v where v.version = p_policy_version for share;
  if not found then
    raise exception 'consent version not approved' using errcode = 'FMC01';
  end if;
  insert into public.fm_group_share_preferences (group_id, user_id, scope, policy_version, confirmed_at)
    values (p_group_id, actor, p_scope, p_policy_version, clock_timestamp())
    on conflict (group_id, user_id) do update set scope = excluded.scope,
      policy_version = excluded.policy_version, confirmed_at = excluded.confirmed_at, updated_at = now();
end $$;

-- 本人の範囲を、本人が active に所属する active なグループごとに返す（行が無いグループは非公開）。
-- 本人は版の表を読めないので、consent_current（共有中なのに、版が取り下げられたか、
-- 承認し直された後にまだ同意していなければ false）をここで返す。
-- p_group_id を渡すとそのグループだけ。所属していない・停止したグループは 0 行になる。
create function public.fm_group_my_shares(p_group_id uuid default null)
returns table (group_id uuid, scope text, policy_version text, confirmed_at timestamptz, consent_current boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  return query
    select m.group_id, coalesce(p.scope, 'hidden'), p.policy_version, p.confirmed_at,
      p.policy_version is null or exists (select from fm_private.share_policy_versions v
        where v.version = p.policy_version and p.confirmed_at >= v.approved_at)
    from public.fm_group_memberships m
    join public.fm_group_groups g on g.id = m.group_id and g.status = 'active'
    left join public.fm_group_share_preferences p on p.group_id = m.group_id and p.user_id = m.user_id
    where m.user_id = actor and m.status = 'active' and (p_group_id is null or m.group_id = p_group_id)
    order by m.group_id;
end $$;

revoke all on function public.fm_group_my_shares(uuid) from public, anon;
grant execute on function public.fm_group_my_shares(uuid) to authenticated;

commit;
