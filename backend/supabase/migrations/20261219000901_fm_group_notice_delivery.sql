begin;

-- 今日を除く直近7日のうち、3日以上ある項目の中央値を使う。軸は今日と基準の両方がそろうときだけ。
create function fm_private.notice_facts(p_group_id uuid, p_user_id uuid, p_day date)
returns table (targets jsonb, display_name text, facts jsonb, facts_revision text)
language sql stable set search_path = '' as $$
  select s.targets, s.display_name, f.facts,
    encode(sha256(convert_to(jsonb_build_array(s.consent_id, p_day, f.facts)::text, 'UTF8')), 'hex')
  from fm_private.notice_state(p_group_id, p_user_id) s
  join public.fm_condition_daily d on d.user_id = p_user_id and d.day = p_day and d.level = 'low'
    and isfinite(d.updated_at) and d.updated_at <= statement_timestamp() + interval '5 minutes'
  cross join lateral (
    select (array['low','steady','good'])[percentile_disc(0.5) within group
        (order by array_position(array['low','steady','good'], h.level))] as level,
      case when count(h.sleep_band) >= 3 then (array['low','mid','high'])[percentile_disc(0.5) within group
        (order by array_position(array['low','mid','high'], h.sleep_band)) filter (where h.sleep_band is not null)] end as sleep,
      case when count(h.schedule_band) >= 3 then (array['low','mid','high'])[percentile_disc(0.5) within group
        (order by array_position(array['low','mid','high'], h.schedule_band)) filter (where h.schedule_band is not null)] end as schedule
    from public.fm_condition_daily h
    where h.user_id = p_user_id and h.day between p_day - 7 and p_day - 1
      and isfinite(h.updated_at) and h.updated_at <= statement_timestamp() + interval '5 minutes'
    having count(*) >= 3
  ) b
  cross join lateral (
    select jsonb_strip_nulls(jsonb_build_object(
      'today', jsonb_build_object('level', d.level,
        'sleep', case when s.scope = 'axes' and b.sleep is not null then d.sleep_band end,
        'schedule', case when s.scope = 'axes' and b.schedule is not null then d.schedule_band end),
      'baseline', jsonb_build_object('level', b.level,
        'sleep', case when s.scope = 'axes' and d.sleep_band is not null then b.sleep end,
        'schedule', case when s.scope = 'axes' and d.schedule_band is not null then b.schedule end)
    )) as facts
  ) f
  where s.status = 'enabled'
$$;

-- 一覧には段階も名前も出さない。基準のない人や当日処理済みの人で先頭の枠を埋めない。
create function public.fm_group_notice_candidates(p_day date)
returns table (group_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select n.group_id, n.user_id from fm_private.group_notice_rules n
  where n.targets is not null and not exists (select from public.fm_group_notice_sends r
      where r.group_id = n.group_id and r.user_id = n.user_id and r.day = p_day)
    and exists (select from fm_private.notice_facts(n.group_id, n.user_id, p_day))
  order by n.group_id, n.user_id limit 4
$$;

-- 先に始まった変更を待ってから別の文で読み直す。外部通信中にはロックを持たない。
create function fm_private.lock_notice(p_group_id uuid, p_user_id uuid, p_day date)
returns void language plpgsql set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id for share;
  perform from public.fm_group_share_preferences s join fm_private.share_policy_versions v on v.version = s.policy_version
    where s.group_id = p_group_id and s.user_id = p_user_id for share of s, v;
  perform from fm_private.group_notice_rules where group_id = p_group_id and user_id = p_user_id for update;
  perform from public.fm_profiles where user_id = p_user_id for share;
  perform from public.fm_condition_daily where user_id = p_user_id and day between p_day - 7 and p_day
    order by day for share;
end $$;

-- 判定中に定期実行が重なっても、別の投稿先で同意し直しても、その日の判定は1回。
create function public.fm_group_notice_begin(p_group_id uuid, p_user_id uuid, p_day date)
returns table (targets jsonb, facts jsonb, facts_revision text)
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
begin
  perform fm_private.lock_notice(p_group_id, p_user_id, p_day);
  if exists (select from public.fm_group_notice_sends
      where group_id = p_group_id and user_id = p_user_id and day = p_day) then return; end if;
  select * into candidate from fm_private.notice_facts(p_group_id, p_user_id, p_day);
  if not found then return; end if;
  insert into public.fm_group_notice_sends (group_id, user_id, day, provider, result)
    select p_group_id, p_user_id, p_day, jsonb_object_keys(candidate.targets), 'checking';
  return query select candidate.targets, candidate.facts, candidate.facts_revision;
end $$;

-- 判定を待つ間の変更を投稿先ごとに照合する。送信開始へ遷移した1回だけ接続情報を渡す。
create function public.fm_group_notice_send_begin(p_group_id uuid, p_user_id uuid, p_day date,
    p_provider text, p_revision bigint, p_facts_revision text)
returns table (display_name text, token_cipher text, workspace_id text, channel_id text, revision bigint, disabled boolean)
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
begin
  perform fm_private.lock_notice(p_group_id, p_user_id, p_day);
  select * into candidate from fm_private.notice_facts(p_group_id, p_user_id, p_day) f
    where f.facts_revision = p_facts_revision and f.targets -> p_provider = to_jsonb(p_revision);
  if not found then return; end if;
  update public.fm_group_notice_sends set result = 'sending'
    where group_id = p_group_id and user_id = p_user_id and day = p_day and provider = p_provider and result = 'checking';
  if not found then return; end if;
  return query select candidate.display_name, t.* from public.fm_group_connector_target(p_group_id, p_provider) t
    where not t.disabled and t.revision = p_revision and t.channel_id is not null;
end $$;

create function public.fm_group_notice_finish(p_group_id uuid, p_user_id uuid, p_day date, p_provider text, p_result text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_group_notice_sends set result = p_result
    where group_id = p_group_id and user_id = p_user_id and day = p_day
      and (provider = p_provider or (p_provider is null and p_result = 'skipped' and result = 'checking'))
      and ((result = 'checking' and p_result = 'skipped')
        or (result = 'sending' and p_result in ('sent','skipped','failed','rate_limited','unknown')));
end $$;

revoke all on function fm_private.notice_facts(uuid,uuid,date), fm_private.lock_notice(uuid,uuid,date),
  public.fm_group_notice_candidates(date),
  public.fm_group_notice_begin(uuid,uuid,date), public.fm_group_notice_send_begin(uuid,uuid,date,text,bigint,text),
  public.fm_group_notice_finish(uuid,uuid,date,text,text) from public, anon, authenticated, service_role;
grant execute on function public.fm_group_notice_candidates(date), public.fm_group_notice_begin(uuid,uuid,date),
  public.fm_group_notice_send_begin(uuid,uuid,date,text,bigint,text),
  public.fm_group_notice_finish(uuid,uuid,date,text,text) to service_role;

commit;
