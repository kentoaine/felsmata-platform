begin;

-- 個人アプリの AI 同意とは別に、判定と文面作成をそれぞれ取り消せるようにする。
alter table public.fm_profiles
  add column muripo_judge_version text,
  add column muripo_judge_at timestamptz,
  add column muripo_generate_version text,
  add column muripo_generate_at timestamptz,
  add constraint fm_muripo_judge_pair check (
    (muripo_judge_version is null) = (muripo_judge_at is null) and isfinite(muripo_judge_at)
  ),
  add constraint fm_muripo_generate_pair check (
    (muripo_generate_version is null) = (muripo_generate_at is null) and isfinite(muripo_generate_at)
  );

-- 同意、会議、共有範囲、本人の段階を同じ時点で読む。参加者は人数だけを返す。
create function public.fm_group_muripo_context(p_group_id uuid, p_meeting_id uuid)
returns table (
  title text, start_at timestamptz, end_at timestamptz, participant_count int,
  muripo_judge_version text, muripo_judge_at timestamptz,
  muripo_generate_version text, muripo_generate_at timestamptz,
  today jsonb, baseline jsonb
) language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  plan_day date := fm_private.group_plan_day(now());
  share_axes boolean;
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  select exists (
    select from public.fm_group_share_preferences s
    join fm_private.share_policy_versions v on v.version = s.policy_version and s.confirmed_at >= v.approved_at
    where s.group_id = p_group_id and s.user_id = actor and s.scope = 'axes' and 'axes' = any(v.scopes)
  ) into share_axes;

  return query
    with days as (
      select d.day, jsonb_strip_nulls(jsonb_build_object(
        'level', d.level, 'sleep', case when share_axes then d.sleep_band end,
        'schedule', case when share_axes then d.schedule_band end
      )) as stages
      from public.fm_condition_daily d
      where d.user_id = actor and d.day between plan_day - 7 and plan_day
        and isfinite(d.updated_at) and d.updated_at <= now() + interval '5 minutes'
    )
    select m.title, m.start_at, m.end_at,
      (select count(*)::int from public.fm_group_meeting_participants mp
        where mp.group_id = m.group_id and mp.meeting_id = m.id),
      p.muripo_judge_version, p.muripo_judge_at, p.muripo_generate_version, p.muripo_generate_at,
      (select stages from days where day = plan_day),
      coalesce((select jsonb_agg(stages order by day) from days where day < plan_day), '[]'::jsonb)
    from public.fm_group_meetings m
    left join public.fm_profiles p on p.user_id = actor
    where m.group_id = p_group_id and m.id = p_meeting_id;
end $$;

revoke all on function public.fm_group_muripo_context(uuid, uuid) from public, anon;
grant execute on function public.fm_group_muripo_context(uuid, uuid) to authenticated;

commit;
