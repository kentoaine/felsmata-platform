begin;

-- 行がなければ通知も Jev への送信も許さない。退会・停止で共有が消えたら同意も消す。
create table fm_private.group_notice_rules (
  group_id uuid not null,
  user_id uuid not null,
  primary key (group_id, user_id),
  foreign key (group_id, user_id) references public.fm_group_share_preferences on delete cascade,
  consent_id uuid not null default gen_random_uuid(),
  preview_id text not null,
  targets jsonb,
  notice_version text not null,
  judge_version text not null,
  judge_scope text not null check (judge_scope in ('overall','axes')),
  confirmed_at timestamptz not null default clock_timestamp()
);
alter table fm_private.group_notice_rules enable row level security;
revoke all on fm_private.group_notice_rules from public, anon, authenticated, service_role;

-- 判定前に全投稿先の枠を一度に確保する。中断・失敗・結果不明でも枠は戻さない。
create table public.fm_group_notice_sends (
  group_id uuid not null references public.fm_group_groups on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  provider text not null check (provider in ('slack','discord','line')),
  result text not null check (result in ('checking','sending','skipped','sent','failed','rate_limited','unknown')),
  primary key (group_id, user_id, day, provider)
);
create index fm_group_notice_sends_user on public.fm_group_notice_sends (user_id, day);
alter table public.fm_group_notice_sends enable row level security;
revoke all on public.fm_group_notice_sends from public, anon, authenticated, service_role;
grant select on public.fm_group_notice_sends to authenticated;
create policy own_read on public.fm_group_notice_sends for select to authenticated
  using (user_id = (select fm_private.group_user_id()));

-- 追加した接続をすぐに解除して元の組み合わせに戻っても、以前の同意を復活させない。
create function fm_private.invalidate_notice_targets() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op <> 'INSERT' and old.disabled_at is null and old.channel_id is not null)
    or (tg_op <> 'DELETE' and new.disabled_at is null and new.channel_id is not null) then
    update fm_private.group_notice_rules set targets = null
      where group_id = coalesce(new.group_id, old.group_id) and targets is not null;
  end if;
  return null;
end $$;
create trigger fm_group_notice_targets after insert or delete or update of revision, disabled_at, channel_id, workspace_id
  on public.fm_group_connector_connections for each row execute function fm_private.invalidate_notice_targets();

-- 画面の確認・保存・定期実行で、現在の所属・共有・同意・接続を同じ条件で照合する。
-- preview_id は表示名や共有の同意が変わったことを検出する。投稿先の版は provider ごとに別に照合する。
create function fm_private.notice_state(p_group_id uuid, p_user_id uuid)
returns table (status text, scope text, display_name text, preview_id text, destinations jsonb, targets jsonb, consent_id uuid)
language sql stable set search_path = '' as $$
  select case
      when n.user_id is null then 'off'
      when n.targets is distinct from d.targets then 'destination_changed'
      when v.version is null or n.preview_id <> preview.id or n.judge_scope <> s.scope
        or n.notice_version <> 'notice-v1' or n.judge_version <> 'notice-jev-v1'
        or n.confirmed_at + interval '180 days' <= clock_timestamp() then 'consent_required'
      else 'enabled' end,
    case when v.version is not null then s.scope else 'hidden' end,
    coalesce(left(p.display_name, 41), ''), preview.id, d.destinations, d.targets, n.consent_id
  from public.fm_group_memberships m
  join public.fm_group_groups g on g.id = m.group_id and g.status = 'active'
  left join public.fm_group_share_preferences s using (group_id, user_id)
  left join fm_private.share_policy_versions v on v.version = s.policy_version
    and s.confirmed_at >= v.approved_at and s.scope in ('overall','axes') and s.scope = any(v.scopes)
  left join public.fm_profiles p on p.user_id = m.user_id
  left join fm_private.group_notice_rules n on n.group_id = m.group_id and n.user_id = m.user_id
  cross join lateral (
    select encode(sha256(convert_to(jsonb_build_array(m.group_id, m.user_id, p.display_name, s.scope, s.policy_version,
      extract(epoch from s.confirmed_at))::text, 'UTF8')), 'hex') as id
  ) preview
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('provider', c.provider, 'revision', c.revision,
      'workspace_name', c.workspace_name, 'channel_name', c.channel_name) order by c.provider), '[]') as destinations,
      coalesce(jsonb_object_agg(c.provider, c.revision), '{}') as targets
    from public.fm_group_connector_connections c
    where c.group_id = m.group_id and c.disabled_at is null and c.channel_id is not null
  ) d
  where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active'
$$;

create function public.fm_group_notice(p_group_id uuid)
returns table (status text, scope text, display_name text, preview_id text, destinations jsonb)
language sql stable security definer set search_path = '' as $$
  select status, scope, display_name, preview_id, destinations
  from fm_private.notice_state(p_group_id, fm_private.group_user_id())
$$;

create function public.fm_group_set_notice(p_group_id uuid, p_targets jsonb, p_preview_id text,
    p_notice_version text, p_judge_version text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  current_state record;
begin
  -- 接続先・所属の変更と同じグループ行を先に押さえる。
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  if p_targets is null then
    delete from fm_private.group_notice_rules where group_id = p_group_id and user_id = actor;
    return;
  end if;
  perform from public.fm_group_share_preferences s join fm_private.share_policy_versions v on v.version = s.policy_version
    where s.group_id = p_group_id and s.user_id = actor for share of s, v;
  select * into current_state from fm_private.notice_state(p_group_id, actor);
  if not found or current_state.scope = 'hidden' or p_targets = '{}' or p_targets <> current_state.targets
      or p_preview_id is distinct from current_state.preview_id or p_notice_version is distinct from 'notice-v1'
      or p_judge_version is distinct from 'notice-jev-v1' then
    raise sqlstate 'PT409' using message = 'notice changed';
  end if;
  insert into fm_private.group_notice_rules (group_id, user_id, preview_id, targets, notice_version, judge_version, judge_scope)
    values (p_group_id, actor, p_preview_id, p_targets, p_notice_version, p_judge_version, current_state.scope)
    on conflict (group_id, user_id) do update set consent_id = excluded.consent_id, preview_id = excluded.preview_id,
      targets = excluded.targets, notice_version = excluded.notice_version, judge_version = excluded.judge_version,
      judge_scope = excluded.judge_scope, confirmed_at = excluded.confirmed_at;
end $$;

revoke all on function fm_private.invalidate_notice_targets(), fm_private.notice_state(uuid,uuid),
  public.fm_group_notice(uuid), public.fm_group_set_notice(uuid,jsonb,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_group_notice(uuid), public.fm_group_set_notice(uuid,jsonb,text,text,text) to authenticated;

commit;
