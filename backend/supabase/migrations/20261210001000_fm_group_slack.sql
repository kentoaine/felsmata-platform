begin;

-- 要件 §4.3 の connector_connections のうち、フェーズ1の provider = slack の行だけを持つ。
create table public.fm_group_slack_connections (
  id uuid not null unique default gen_random_uuid(),
  group_id uuid primary key references public.fm_group_groups on delete cascade,
  provider text not null default 'slack' check (provider = 'slack'),
  workspace_id text not null,
  workspace_name text not null,
  bot_user_id text not null,
  channel_id text check (channel_id ~ '^[CG][A-Z0-9]+$'),
  channel_name text,
  installed_by uuid references auth.users on delete set null,
  -- 導入・投稿先の変更・解除のたびに上がる。流れB の「送る」が、画面の見ていた接続と照合する（AC-2-46）。
  revision bigint not null,
  -- Slack がトークンの失効を返したら入る。無効の間は送らず、owner の再接続を待つ（AC-2-15）。
  disabled_at timestamptz,
  status text not null generated always as (case when disabled_at is null then 'active' else 'revoked' end) stored,
  updated_at timestamptz not null default now(),
  check ((channel_id is null) = (channel_name is null))
);
alter table public.fm_group_slack_connections enable row level security;
revoke all on public.fm_group_slack_connections from public, anon, authenticated;
-- メンバーが読めるのは、接続済みか・provider・状態・ワークスペース名・投稿先の名前・照合用の revision だけ（§5.2）。
-- 接続の id と、無効にした時刻（disabled_at）は返さない。無効かどうかは status で分かる。
grant select (group_id, provider, status, workspace_name, channel_name, revision)
  on public.fm_group_slack_connections to authenticated;
create policy member_read on public.fm_group_slack_connections for select to authenticated
  using (public.fm_group_role(group_id) is not null);

create table fm_private.group_slack_tokens (
  group_id uuid primary key references public.fm_group_slack_connections on delete cascade,
  token_cipher text not null
);
create table fm_private.group_slack_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  group_id uuid not null references public.fm_group_groups on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  expires_at timestamptz not null
);
-- revision は接続の行を消しても戻さない。解除のあとに再導入しても、解除前の画面からの送信は照合で止まる。
create table fm_private.group_slack_revisions (
  group_id uuid primary key references public.fm_group_groups on delete cascade,
  revision bigint not null
);
alter table fm_private.group_slack_tokens enable row level security;
alter table fm_private.group_slack_states enable row level security;
alter table fm_private.group_slack_revisions enable row level security;
revoke all on fm_private.group_slack_tokens, fm_private.group_slack_states, fm_private.group_slack_revisions
  from public, anon, authenticated;

-- 流れB の「送る」の記録（§4.3 の muripo_sends）。本文・宛名・グループは持たない。本人だけが読める（AC-2-33）。
create table public.fm_muripo_sends (
  user_id uuid not null references auth.users on delete cascade,
  send_id uuid not null,
  provider text not null check (provider = 'slack'),
  result text not null check (result in ('sending', 'sent', 'rejected_changed', 'failed', 'unknown')),
  created_at timestamptz not null default now(),
  primary key (user_id, send_id)
);
alter table public.fm_muripo_sends enable row level security;
revoke all on public.fm_muripo_sends from public, anon, authenticated;
grant select on public.fm_muripo_sends to authenticated;
create policy own_read on public.fm_muripo_sends for select to authenticated
  using (user_id = (select fm_private.group_user_id()));

-- Slack の接続を変える関数は、ここでロックを取る。順序はいつも「ワークスペース → グループの行」。
-- 有効な接続の数を変える関数（complete・disconnect・disable）はワークスペースを渡し、同じワークスペースでの
-- 「最後の1件か」の判定を直列にする。接続の数を変えない関数（begin・set_channel）は null を渡し、行だけをロックする。
-- グループの行のロックは所属の変更・停止と同じもので、停止・解除と導入を直列にする。
create function fm_private.lock_slack(p_workspace_id text, p_group_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if p_workspace_id is not null then
    perform pg_advisory_xact_lock(hashtext('fm_group_slack:' || p_workspace_id));
  end if;
  perform from public.fm_group_groups where id = p_group_id for update;
end $$;

-- p_user_id がグループの active な owner か。service role から呼ぶ関数でも、本人の ID で確かめる。
-- 解除だけは停止したグループでも owner に許す（§5.2）。導入と投稿先の変更は止める。
create function fm_private.require_slack_owner(p_group_id uuid, p_user_id uuid, p_allow_stopped boolean default false)
returns void language plpgsql set search_path = '' as $$
begin
  if not exists (select from public.fm_group_memberships m join public.fm_group_groups g on g.id = m.group_id
      where m.group_id = p_group_id and m.user_id = p_user_id and m.role = 'owner' and m.status = 'active'
        and (p_allow_stopped or g.status = 'active')) then
    raise insufficient_privilege;
  end if;
end $$;

create function fm_private.next_slack_revision(p_group_id uuid) returns bigint
language sql set search_path = '' as $$
  insert into fm_private.group_slack_revisions values (p_group_id, 1)
    on conflict (group_id) do update set revision = fm_private.group_slack_revisions.revision + 1
    returning revision
$$;
revoke all on function fm_private.lock_slack(text, uuid), fm_private.require_slack_owner(uuid, uuid, boolean),
  fm_private.next_slack_revision(uuid) from public, anon, authenticated;

-- 導入の始まり。state を本人とグループに結び付けるだけで、接続は作らない（作るのは service role の complete）。
create function public.fm_group_slack_begin(p_group_id uuid, p_state_hash text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_slack(null, p_group_id);
  perform fm_private.require_slack_owner(p_group_id, fm_private.group_user_id());
  delete from fm_private.group_slack_states where group_id = p_group_id and expires_at <= clock_timestamp();
  insert into fm_private.group_slack_states values
    (p_state_hash, p_group_id, fm_private.group_user_id(), clock_timestamp() + interval '10 minutes');
end $$;

-- Worker が Slack に code を渡す前に、本人の JWT で state を確かめ、暗号化の AAD に使う group_id を得る。
create function public.fm_group_slack_state_group(p_state_hash text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  select group_id into gid from fm_private.group_slack_states
    where state_hash = p_state_hash and user_id = fm_private.group_user_id() and expires_at > clock_timestamp();
  if gid is null or public.fm_group_role(gid, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  return gid;
end $$;

-- 導入の完了。Worker の service role だけが呼ぶ。API は先に本人の JWT で state と owner を確かめ
-- （fm_group_slack_state_group）、Slack の auth.test で Bot とワークスペースを照合してから、本人の ID を渡す。
-- 照合していない workspace_id の接続を authenticated が作り、他のグループの「最後の1件か」の判定を変えないようにする。
-- DB でも、state が p_user_id に結び付いていること、p_user_id がいまも owner であることを確かめる。
create function public.fm_group_slack_complete(p_user_id uuid, p_state_hash text, p_workspace_id text,
    p_workspace_name text, p_bot_user_id text, p_token_cipher text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  select group_id into gid from fm_private.group_slack_states
    where state_hash = p_state_hash and user_id = p_user_id and expires_at > clock_timestamp();
  if gid is null then raise insufficient_privilege; end if;
  perform fm_private.lock_slack(p_workspace_id, gid);
  perform fm_private.require_slack_owner(gid, p_user_id);
  delete from fm_private.group_slack_states where state_hash = p_state_hash and group_id = gid
    and user_id = p_user_id and expires_at > clock_timestamp();
  if not found then raise insufficient_privilege; end if;
  insert into public.fm_group_slack_connections (group_id, workspace_id, workspace_name, bot_user_id, installed_by, revision)
    values (gid, p_workspace_id, p_workspace_name, p_bot_user_id, p_user_id, fm_private.next_slack_revision(gid))
    on conflict (group_id) do update set workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name,
      bot_user_id = excluded.bot_user_id, installed_by = excluded.installed_by, updated_at = clock_timestamp(),
      channel_id = null, channel_name = null, revision = excluded.revision, disabled_at = null;
  insert into fm_private.group_slack_tokens values (gid, p_token_cipher)
    on conflict (group_id) do update set token_cipher = excluded.token_cipher;
  return gid;
end $$;

-- 投稿先の変更。Worker の service role だけが呼ぶ。API は本人の JWT で owner を確かめ、p_revision の接続の
-- トークンで Slack の一覧（users.conversations）を読み、そこにあるチャンネルだけを渡す。
-- 一覧を読んだあとに再導入・解除・無効化があれば（revision が合わなければ）書かずに 409。
create function public.fm_group_slack_set_channel(p_user_id uuid, p_group_id uuid, p_revision bigint,
    p_channel_id text, p_channel_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_slack(null, p_group_id);
  perform fm_private.require_slack_owner(p_group_id, p_user_id);
  update public.fm_group_slack_connections set channel_id = p_channel_id, channel_name = p_channel_name,
    revision = fm_private.next_slack_revision(p_group_id), updated_at = clock_timestamp()
    where group_id = p_group_id and revision = p_revision and disabled_at is null;
  if not found then raise sqlstate 'PT409' using message = 'slack connection changed'; end if;
end $$;

-- p_revision は API が暗号文と一緒に読んだ revision。いまの接続と合わなければ消さずに 409。
-- その間に再導入された新しい接続は消さない。暗号文が無い・読み出せなかったときは null で、無条件に消す。
-- 返す値は Slack のトークンを失効させてよいか。同じワークスペースを複数のグループが同じ Bot でつなげるので、
-- そのワークスペースの有効な接続がほかのグループに残っている間は false（共有 Bot を失効させない）。
-- ワークスペースはロックの前に読み、ロックを取ってから読み直す。その間に別のワークスペースへ再導入されていたら 409。
-- 接続が無ければ何も消さずに false（導入の途中の state も残し、そのコールバックを通す）。
create function public.fm_group_slack_disconnect(p_group_id uuid, p_revision bigint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  workspace text := (select c.workspace_id from public.fm_group_slack_connections c where c.group_id = p_group_id);
  locked record;
begin
  perform fm_private.lock_slack(workspace, p_group_id);
  perform fm_private.require_slack_owner(p_group_id, fm_private.group_user_id(), true);
  select c.workspace_id, c.revision into locked from public.fm_group_slack_connections c where c.group_id = p_group_id;
  if not found then return false; end if;
  if locked.workspace_id is distinct from workspace or (p_revision is not null and locked.revision <> p_revision) then
    raise sqlstate 'PT409' using message = 'slack connection changed';
  end if;
  delete from fm_private.group_slack_states where group_id = p_group_id;
  delete from public.fm_group_slack_connections where group_id = p_group_id;
  perform fm_private.next_slack_revision(p_group_id);
  return not exists (select from public.fm_group_slack_connections c
    where c.workspace_id = workspace and c.disabled_at is null);
end $$;

-- Slack がトークンの失効を返したら、接続を無効にする。Worker の service role だけが呼ぶ。
-- 呼ぶ前に API が本人の JWT で owner（チャンネルの照会）か active なメンバー（送信の照合）かを確かめる。
-- p_revision は失効を受けたトークンと一緒に読んだ revision。いまの接続と合うときだけ無効にし、
-- その間に再導入・投稿先の変更があった新しい接続は巻き込まない。
-- 有効な接続の数を変えるので、解除と同じくワークスペースのロックを取る（revision が合えばワークスペースも同じ）。
create function public.fm_group_slack_disable(p_group_id uuid, p_revision bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  workspace text := (select c.workspace_id from public.fm_group_slack_connections c
    where c.group_id = p_group_id and c.revision = p_revision);
begin
  if workspace is null then return; end if;
  perform fm_private.lock_slack(workspace, p_group_id);
  update public.fm_group_slack_connections set disabled_at = clock_timestamp()
    where group_id = p_group_id and revision = p_revision and disabled_at is null;
end $$;

-- 流れB の「送る」の始まり。送信操作の ID を本人の行として先に書き、同じ ID の2回目は1回目の結果を返す。
-- 返す result: send（送ってよい）／ rejected_changed（いまの接続・投稿先・revision と合わない）／
-- 同じ ID の2回目なら記録済みの結果（sending・sent・failed・unknown・rejected_changed）。
create function public.fm_group_slack_send_begin(p_group_id uuid, p_send_id uuid, p_revision bigint)
returns table (result text, channel_name text, revision bigint, disabled boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid uuid := fm_private.group_user_id();
  conn public.fm_group_slack_connections;
  prior text;
begin
  -- 投稿先の変更・解除（グループ行の for update）と直列にする。
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  select * into conn from public.fm_group_slack_connections c where c.group_id = p_group_id;
  insert into public.fm_muripo_sends (user_id, send_id, provider, result) values (uid, p_send_id, 'slack', 'sending')
    on conflict do nothing;
  if not found then
    select s.result into prior from public.fm_muripo_sends s where s.user_id = uid and s.send_id = p_send_id;
    return query select prior, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  if conn.group_id is null or conn.disabled_at is not null or conn.channel_id is null or conn.revision <> p_revision then
    update public.fm_muripo_sends s set result = 'rejected_changed' where s.user_id = uid and s.send_id = p_send_id;
    return query select 'rejected_changed'::text, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  return query select 'send'::text, conn.channel_name, conn.revision, false;
end $$;

-- 送信の結果を本人の送信中の記録に残すだけ。接続には触らない（失効による無効化は service role の fm_group_slack_disable）。
create function public.fm_group_slack_send_finish(p_send_id uuid, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_result not in ('sent', 'rejected_changed', 'failed', 'unknown') then
    raise sqlstate '23514' using message = 'invalid send result';
  end if;
  update public.fm_muripo_sends set result = p_result
    where user_id = fm_private.group_user_id() and send_id = p_send_id and result = 'sending';
  if not found then raise insufficient_privilege; end if;
end $$;

-- 暗号文の取り出しは Worker の service role だけ。呼ぶ前に API が本人の owner／active メンバーを確かめる。
create function public.fm_group_slack_token(p_group_id uuid)
returns table (token_cipher text, workspace_id text, channel_id text, revision bigint)
language sql stable security definer set search_path = '' as $$
  select t.token_cipher, c.workspace_id, c.channel_id, c.revision
  from fm_private.group_slack_tokens t join public.fm_group_slack_connections c on c.group_id = t.group_id
  where t.group_id = p_group_id
$$;

revoke all on function public.fm_group_slack_begin(uuid,text), public.fm_group_slack_state_group(text),
  public.fm_group_slack_complete(uuid,text,text,text,text,text), public.fm_group_slack_set_channel(uuid,uuid,bigint,text,text),
  public.fm_group_slack_disconnect(uuid,bigint), public.fm_group_slack_disable(uuid,bigint),
  public.fm_group_slack_send_begin(uuid,uuid,bigint), public.fm_group_slack_send_finish(uuid,text),
  public.fm_group_slack_token(uuid) from public, anon, authenticated;
grant execute on function public.fm_group_slack_begin(uuid,text), public.fm_group_slack_state_group(text),
  public.fm_group_slack_disconnect(uuid,bigint),
  public.fm_group_slack_send_begin(uuid,uuid,bigint), public.fm_group_slack_send_finish(uuid,text) to authenticated;
-- service role（Worker）だけ: Slack のトークンの読み出し・書き込み（導入）・無効化の3つ〔本人の 2026-12-10 20:01 の決定〕と、
-- 投稿先の設定（拡張。本人の確認待ち）。
grant execute on function public.fm_group_slack_token(uuid), public.fm_group_slack_disable(uuid,bigint),
  public.fm_group_slack_complete(uuid,text,text,text,text,text),
  public.fm_group_slack_set_channel(uuid,uuid,bigint,text,text) to service_role;

commit;
