begin;

-- 既存の接続・暗号文・発行中の state・解除後の revision も同じ行を使い続ける。
drop function public.fm_group_slack_begin(uuid,text), public.fm_group_slack_state_group(text),
  public.fm_group_slack_complete(uuid,text,text,text,text,text), public.fm_group_slack_set_channel(uuid,uuid,bigint,text,text),
  public.fm_group_slack_disconnect(uuid,bigint), public.fm_group_slack_disable(uuid,bigint),
  public.fm_group_slack_send_begin(uuid,uuid,bigint), public.fm_group_slack_send_finish(uuid,text),
  public.fm_group_slack_token(uuid);
drop function fm_private.lock_slack(text,uuid), fm_private.next_slack_revision(uuid);
alter function fm_private.require_slack_owner(uuid,uuid,boolean) rename to require_connector_owner;

alter table fm_private.group_slack_tokens rename to group_connector_tokens;
alter table fm_private.group_connector_tokens drop constraint group_slack_tokens_group_id_fkey,
  drop constraint group_slack_tokens_pkey, add column provider text not null default 'slack';
alter table public.fm_group_slack_connections rename to fm_group_connector_connections;
alter table public.fm_group_connector_connections
  drop constraint fm_group_slack_connections_pkey,
  drop constraint fm_group_slack_connections_provider_check,
  drop constraint fm_group_slack_connections_channel_id_check,
  alter column provider drop default, alter column bot_user_id drop not null,
  add primary key (group_id, provider),
  add check (provider in ('slack','discord','line')),
  add check ((provider = 'slack') = (bot_user_id is not null)),
  add check (case provider
    when 'slack' then channel_id is null or channel_id ~ '^[CG][A-Z0-9]+$'
    when 'discord' then workspace_id ~ '^[0-9]{1,20}$' and (channel_id is null or channel_id ~ '^[0-9]{1,20}$')
    when 'line' then workspace_id ~ '^[CR][0-9a-f]{32}$' and channel_id is not null and channel_id = workspace_id
  end);
create index fm_group_connector_workspace on public.fm_group_connector_connections(provider, workspace_id)
  where disabled_at is null;

-- グループ別の暗号文があるのは Slack だけ。共通 Bot の鍵は Worker に留める。
alter table fm_private.group_connector_tokens
  alter column provider drop default, add check (provider = 'slack'), add primary key (group_id, provider),
  add foreign key (group_id, provider) references public.fm_group_connector_connections on delete cascade;
alter table fm_private.group_slack_states rename to group_connector_states;
alter table fm_private.group_connector_states add column provider text not null default 'slack'
  check (provider in ('slack','discord','line'));
alter table fm_private.group_connector_states alter column provider drop default;
create index group_connector_states_group on fm_private.group_connector_states(group_id, provider);
alter table fm_private.group_slack_revisions rename to group_connector_revisions;
alter table fm_private.group_connector_revisions add column provider text not null default 'slack'
  check (provider in ('slack','discord','line'));
alter table fm_private.group_connector_revisions drop constraint group_slack_revisions_pkey,
  alter column provider drop default, add primary key (group_id, provider);
alter table public.fm_muripo_sends drop constraint fm_muripo_sends_provider_check,
  add check (provider in ('slack','discord','line'));

-- 接続数を変えるときは provider と接続先のロック、次に所属変更と同じグループ行のロック。
create function fm_private.lock_connector(p_provider text, p_workspace_id text, p_group_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if p_workspace_id is not null then
    perform pg_advisory_xact_lock(hashtext('fm_group_connector:' || p_provider || ':' || p_workspace_id));
  end if;
  perform from public.fm_group_groups where id = p_group_id for update;
end $$;

create function fm_private.next_connector_revision(p_group_id uuid, p_provider text) returns bigint
language sql set search_path = '' as $$
  insert into fm_private.group_connector_revisions(group_id, provider, revision) values (p_group_id, p_provider, 1)
    on conflict (group_id, provider) do update set revision = fm_private.group_connector_revisions.revision + 1
    returning revision
$$;
revoke all on function fm_private.lock_connector(text,text,uuid), fm_private.next_connector_revision(uuid,text),
  fm_private.require_connector_owner(uuid,uuid,boolean) from public, anon, authenticated, service_role;

create function public.fm_group_connector_begin(p_group_id uuid, p_provider text, p_state_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare expiry timestamptz;
begin
  perform fm_private.lock_connector(p_provider, null, p_group_id);
  perform fm_private.require_connector_owner(p_group_id, fm_private.group_user_id());
  -- LINE の合言葉は再発行した時点で前のものを使えなくする。
  delete from fm_private.group_connector_states where group_id = p_group_id and provider = p_provider
    and (p_provider = 'line' or expires_at <= clock_timestamp());
  expiry := clock_timestamp() + interval '10 minutes';
  insert into fm_private.group_connector_states(state_hash, group_id, provider, user_id, expires_at)
    values (p_state_hash, p_group_id, p_provider, fm_private.group_user_id(), expiry);
  return expiry;
end $$;

create function public.fm_group_connector_state_group(p_provider text, p_state_hash text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  select group_id into gid from fm_private.group_connector_states
    where provider = p_provider and provider <> 'line' and state_hash = p_state_hash
      and user_id = fm_private.group_user_id() and expires_at > clock_timestamp();
  if gid is null or public.fm_group_role(gid, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  return gid;
end $$;

-- OAuth は JWT の本人と照合する。署名済み LINE イベントでは合言葉を発行した本人を使う。
-- どちらもロック後に owner・期限を再確認し、同じトランザクションで一度だけ消費する。
create function public.fm_group_connector_complete(p_provider text, p_user_id uuid, p_state_hash text,
    p_workspace_id text, p_workspace_name text, p_bot_user_id text, p_token_cipher text, p_event_at timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  pending fm_private.group_connector_states;
  line boolean := p_provider = 'line';
begin
  if line <> (p_user_id is null) or line <> (p_event_at is not null)
      or (p_provider = 'slack') <> (p_token_cipher is not null) then raise insufficient_privilege; end if;
  select * into pending from fm_private.group_connector_states
    where provider = p_provider and state_hash = p_state_hash and expires_at > clock_timestamp()
      and (user_id = p_user_id or (line and p_event_at >= expires_at - interval '10 minutes' and p_event_at < expires_at));
  if not found then
    if line then return null; end if;
    raise insufficient_privilege;
  end if;
  perform fm_private.lock_connector(p_provider, p_workspace_id, pending.group_id);
  perform fm_private.require_connector_owner(pending.group_id, pending.user_id);
  delete from fm_private.group_connector_states where state_hash = p_state_hash and provider = p_provider
    and group_id = pending.group_id and user_id = pending.user_id and expires_at = pending.expires_at
    and expires_at > clock_timestamp();
  if not found then
    if line then return null; end if;
    raise insufficient_privilege;
  end if;
  insert into public.fm_group_connector_connections (group_id, provider, workspace_id, workspace_name,
      bot_user_id, channel_id, channel_name, installed_by, revision, updated_at)
    values (pending.group_id, p_provider, p_workspace_id, p_workspace_name, p_bot_user_id,
      case when line then p_workspace_id end, case when line then p_workspace_name end, pending.user_id,
      fm_private.next_connector_revision(pending.group_id, p_provider), coalesce(p_event_at, clock_timestamp()))
    on conflict (group_id, provider) do update set workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name,
      bot_user_id = excluded.bot_user_id, installed_by = excluded.installed_by, updated_at = excluded.updated_at,
      channel_id = excluded.channel_id, channel_name = excluded.channel_name, revision = excluded.revision, disabled_at = null;
  if p_token_cipher is not null then
    insert into fm_private.group_connector_tokens(group_id, provider, token_cipher)
      values (pending.group_id, p_provider, p_token_cipher)
      on conflict (group_id, provider) do update set token_cipher = excluded.token_cipher;
  end if;
  return pending.group_id;
end $$;

create function public.fm_group_connector_set_channel(p_provider text, p_user_id uuid, p_group_id uuid, p_revision bigint,
    p_channel_id text, p_channel_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_connector(p_provider, null, p_group_id);
  perform fm_private.require_connector_owner(p_group_id, p_user_id);
  update public.fm_group_connector_connections set channel_id = p_channel_id, channel_name = p_channel_name,
    revision = fm_private.next_connector_revision(p_group_id, p_provider), updated_at = clock_timestamp()
    where group_id = p_group_id and provider = p_provider and provider <> 'line'
      and revision = p_revision and disabled_at is null;
  if not found then raise sqlstate 'PT409' using message = 'connection changed'; end if;
end $$;

-- 最後の有効な接続なら true。暗号文を読めない Slack は従来どおり DB 側だけ解除できる。
create function public.fm_group_connector_disconnect(p_group_id uuid, p_provider text, p_revision bigint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  workspace text := (select workspace_id from public.fm_group_connector_connections
    where group_id = p_group_id and provider = p_provider);
  locked record;
begin
  perform fm_private.lock_connector(p_provider, workspace, p_group_id);
  perform fm_private.require_connector_owner(p_group_id, fm_private.group_user_id(), true);
  select workspace_id, revision into locked from public.fm_group_connector_connections
    where group_id = p_group_id and provider = p_provider;
  if not found then return false; end if;
  if locked.workspace_id is distinct from workspace or
      ((p_provider <> 'slack' or p_revision is not null) and locked.revision is distinct from p_revision) then
    raise sqlstate 'PT409' using message = 'connection changed';
  end if;
  delete from fm_private.group_connector_states where group_id = p_group_id and provider = p_provider;
  delete from public.fm_group_connector_connections where group_id = p_group_id and provider = p_provider;
  perform fm_private.next_connector_revision(p_group_id, p_provider);
  return not exists (select from public.fm_group_connector_connections
    where provider = p_provider and workspace_id = workspace and disabled_at is null);
end $$;

create function public.fm_group_connector_disable(p_group_id uuid, p_provider text, p_revision bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  workspace text := (select workspace_id from public.fm_group_connector_connections
    where group_id = p_group_id and provider = p_provider and revision = p_revision);
begin
  if workspace is null then return; end if;
  perform fm_private.lock_connector(p_provider, workspace, p_group_id);
  update public.fm_group_connector_connections set disabled_at = clock_timestamp()
    where group_id = p_group_id and provider = p_provider and revision = p_revision and disabled_at is null;
end $$;

-- LINE の退出は同じトークの全接続に届く。再配信された古い退出で再接続を無効にしない。
create function public.fm_group_connector_line_leave(p_workspace_id text, p_event_at timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_connector('line', p_workspace_id, null);
  perform from public.fm_group_groups g join public.fm_group_connector_connections c on c.group_id = g.id
    where c.provider = 'line' and c.workspace_id = p_workspace_id and c.disabled_at is null order by g.id for update of g;
  update public.fm_group_connector_connections set disabled_at = p_event_at
    where provider = 'line' and workspace_id = p_workspace_id and disabled_at is null and updated_at <= p_event_at;
end $$;

-- 送信操作は本人ごとに一意。同じ ID で別の provider に送り直したり、成功を取り違えたりしない。
create function public.fm_group_connector_send_begin(p_group_id uuid, p_provider text, p_send_id uuid, p_revision bigint)
returns table (result text, channel_name text, revision bigint, disabled boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid uuid := fm_private.group_user_id();
  conn public.fm_group_connector_connections;
  prior text;
begin
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  select * into conn from public.fm_group_connector_connections c
    where c.group_id = p_group_id and c.provider = p_provider;
  insert into public.fm_muripo_sends (user_id, send_id, provider, result) values (uid, p_send_id, p_provider, 'sending')
    on conflict do nothing;
  if not found then
    select s.result into prior from public.fm_muripo_sends s
      where s.user_id = uid and s.send_id = p_send_id and s.provider = p_provider;
    if not found then raise sqlstate 'PT409' using message = 'send id already used'; end if;
    return query select prior, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  if conn.disabled_at is not null or conn.channel_id is null or conn.revision is distinct from p_revision then
    update public.fm_muripo_sends s set result = 'rejected_changed' where s.user_id = uid and s.send_id = p_send_id;
    return query select 'rejected_changed'::text, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  return query select 'send'::text, conn.channel_name, conn.revision, false;
end $$;

create function public.fm_group_connector_send_finish(p_provider text, p_send_id uuid, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_result not in ('sent', 'rejected_changed', 'failed', 'unknown') then
    raise sqlstate '23514' using message = 'invalid send result';
  end if;
  update public.fm_muripo_sends set result = p_result
    where user_id = fm_private.group_user_id() and provider = p_provider and send_id = p_send_id and result = 'sending';
  if not found then raise insufficient_privilege; end if;
end $$;

-- 解除では失効済みの接続も読む。送信・一覧は照合後の失効もここで検出する。
create function public.fm_group_connector_target(p_group_id uuid, p_provider text)
returns table (token_cipher text, workspace_id text, channel_id text, revision bigint, disabled boolean)
language sql stable security definer set search_path = '' as $$
  select t.token_cipher, c.workspace_id, c.channel_id, c.revision, c.disabled_at is not null
  from public.fm_group_connector_connections c left join fm_private.group_connector_tokens t using (group_id, provider)
  where c.group_id = p_group_id and c.provider = p_provider
$$;

revoke all on function public.fm_group_connector_begin(uuid,text,text), public.fm_group_connector_state_group(text,text),
  public.fm_group_connector_complete(text,uuid,text,text,text,text,text,timestamptz),
  public.fm_group_connector_set_channel(text,uuid,uuid,bigint,text,text), public.fm_group_connector_disconnect(uuid,text,bigint),
  public.fm_group_connector_disable(uuid,text,bigint), public.fm_group_connector_line_leave(text,timestamptz),
  public.fm_group_connector_send_begin(uuid,text,uuid,bigint), public.fm_group_connector_send_finish(text,uuid,text),
  public.fm_group_connector_target(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.fm_group_connector_begin(uuid,text,text), public.fm_group_connector_state_group(text,text),
  public.fm_group_connector_disconnect(uuid,text,bigint), public.fm_group_connector_send_begin(uuid,text,uuid,bigint),
  public.fm_group_connector_send_finish(text,uuid,text) to authenticated;
grant execute on function public.fm_group_connector_target(uuid,text), public.fm_group_connector_disable(uuid,text,bigint),
  public.fm_group_connector_complete(text,uuid,text,text,text,text,text,timestamptz),
  public.fm_group_connector_set_channel(text,uuid,uuid,bigint,text,text),
  public.fm_group_connector_line_leave(text,timestamptz) to service_role;

commit;
