\set ON_ERROR_STOP on
begin;
insert into auth.users select md5('share-' || actor)::uuid
  from unnest(array['owner','overall','axes','hidden','waiting','pending','outsider']) actor;
insert into public.fm_profiles (user_id, onboarded_at)
  select md5('share-' || actor)::uuid, now() from unnest(array['overall','axes','hidden','waiting','pending']) actor;
insert into public.fm_condition_daily (user_id, day, score, level, sleep_score, recovery_score, schedule_score,
    sleep_band, recovery_band, schedule_band)
  select md5('share-' || actor)::uuid, fm_private.group_plan_day(now()) - lag, 70, 'good', 60, 50, 40, 'high', 'mid', 'low'
  from unnest(array['owner','overall','axes','hidden','pending','outsider']) actor, unnest(array[0, 1]) lag;
insert into public.fm_condition_daily (user_id, day, score, level)
  values (md5('share-waiting')::uuid, fm_private.group_plan_day(now()) - 1, 30, 'low');
-- マイグレーションが入れる版は、同意文 v1 の1行だけで、許す範囲は総合の段階だけ。
do $$ begin
  if (select array_agg(version || ':' || array_to_string(scopes, ',')) from fm_private.share_policy_versions)
      is distinct from array['2026-12-11-v1-provisional:overall'] then
    raise exception 'マイグレーションが承認した版が想定と違う';
  end if;
end $$;
-- 以下は版の出し入れを確かめるため、承認した版が一つも無い状態から始める（トランザクションの終わりに戻る）。
delete from fm_private.share_policy_versions;
-- 承認した版の出し入れと、本人が書ける updated_at の書き換えを、テストの中から管理者の権限で行う。
create function pg_temp.as_admin(cmd text, id uuid default null) returns void language plpgsql security definer as
$$ begin execute cmd using id; end $$;
set local role authenticated;
create function pg_temp.login(person uuid) returns text language sql as
$$ select set_config('request.jwt.claim.sub', person::text, true) $$;

create function pg_temp.expect(cmd text, wanted int, ids uuid[] default '{}', errors text[] default '{}',
    input text default null)
returns void language plpgsql as $$
declare actual int;
begin
  begin
    execute cmd using ids[1], ids[2], ids[3], input;
    get diagnostics actual = row_count;
  exception when others then
    if wanted <> 0 or not (sqlstate = any(errors)) then raise; end if;
    return;
  end;
  if actual <> wanted then raise exception '%: 期待 % 件、結果 % 件', cmd, wanted, actual; end if;
end $$;

do $$
declare
  owner_id uuid := md5('share-owner')::uuid; overall_id uuid := md5('share-overall')::uuid;
  axes_id uuid := md5('share-axes')::uuid; hidden_id uuid := md5('share-hidden')::uuid;
  waiting_id uuid := md5('share-waiting')::uuid; pending_id uuid := md5('share-pending')::uuid;
  outsider uuid := md5('share-outsider')::uuid; grp uuid := gen_random_uuid(); other uuid := gen_random_uuid();
  actor uuid; token text; stamp text; version text;
  denied text[] := array['42501']; invalid text[] := array['22023']; not_approved text[] := array['FMC01'];
  approve text := 'insert into fm_private.share_policy_versions values (''v-test'', now())';
  today_of text := 'update public.fm_condition_daily set updated_at = %s where user_id = $1 and day = fm_private.group_plan_day(now())';
  shares text := 'select user_id from fm_group_condition_shares($1)';
  row_of text := 'select 1 from fm_group_condition_shares($1) where user_id=$2 and ';
  all_null text := 'level is null and sleep_band is null and schedule_band is null and updated_at is null';
  set_share text := 'select fm_group_set_share($1,$4,''v-test'')';
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, '共有');
  perform fm_group_set_join_approval(grp, 'required');
  perform fm_group_create(other, '共有2');
  reset role;
  token := fm_group_issue_invite(grp);
  set local role authenticated;
  foreach actor in array array[overall_id, axes_id, hidden_id, waiting_id, pending_id] loop
    perform pg_temp.login(actor);
    perform fm_group_accept_invite(token);
  end loop;
  perform pg_temp.login(owner_id);
  foreach actor in array array[overall_id, axes_id, hidden_id, waiting_id] loop
    perform fm_group_approve_membership(grp, actor);
  end loop;

  -- 参加しただけでは行を作らず、全員が非公開に見える。
  perform pg_temp.expect(shares, 5, array[grp]);
  perform pg_temp.expect(shares || ' where state=''hidden'' and ' || all_null, 5, array[grp]);
  perform pg_temp.expect(shares || ' where user_id=$2', 0, array[grp, pending_id]);
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);

  -- 承認した版が一つも無いうちは、共有を始められない。非公開への変更は通る。
  perform pg_temp.login(overall_id);
  perform pg_temp.expect(set_share, 0, array[grp], not_approved, 'overall');
  perform pg_temp.expect(set_share, 0, array[grp], not_approved, 'axes');
  perform fm_group_set_share(grp, 'hidden', 'v-test');
  perform fm_group_set_share(grp, 'hidden', null);
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);

  -- 承認する版は 1〜256 字で、前後に空白・タブ・改行を持たない。
  foreach version in array array['', ' v', E'v\t', E'\nv', E'v\r', repeat('a', 257)] loop
    perform pg_temp.expect('select pg_temp.as_admin(format(''insert into fm_private.share_policy_versions values (%L, now())'', $4))',
      0, '{}', array['23514'], version);
  end loop;
  perform pg_temp.as_admin(format('insert into fm_private.share_policy_versions values (%L, now()), (%L, now())',
    repeat('a', 256), 'v 2026-12'));
  perform pg_temp.as_admin('delete from fm_private.share_policy_versions');

  perform pg_temp.as_admin(approve);
  perform pg_temp.expect(set_share, 0, array[grp], invalid, 'all');
  perform pg_temp.expect(set_share, 0, array[grp], invalid, null);
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',null)', 0, array[grp], invalid);
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',$4)', 0, array[grp], not_approved, 'v-other');
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',$4)', 0, array[grp], not_approved, ' ');
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',$4)', 0, array[grp], not_approved, E'\t');
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);
  perform fm_group_set_share(grp, 'overall', 'v-test');
  perform pg_temp.login(axes_id);
  perform fm_group_set_share(grp, 'overall', 'v-test');
  perform fm_group_set_share(grp, 'axes', 'v-test');
  perform pg_temp.login(waiting_id);
  perform fm_group_set_share(grp, 'axes', 'v-test');
  perform pg_temp.login(hidden_id);
  perform fm_group_set_share(grp, 'hidden', 'v-test');
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);

  foreach actor in array array[owner_id, overall_id, hidden_id] loop
    perform pg_temp.login(actor);
    perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band is null and schedule_band is null and updated_at=now()',
      1, array[grp, overall_id]);
    perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band=''high'' and schedule_band=''low''',
      1, array[grp, axes_id]);
    perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, hidden_id]);
    perform pg_temp.expect(row_of || 'state=''waiting'' and ' || all_null, 1, array[grp, waiting_id]);
  end loop;

  -- 有限でない・5 分より先の updated_at の行は、記録の無い日として返す。5 分までの先は時計の差として通す。
  foreach stamp in array array['''infinity''', '''-infinity''', 'now() + interval ''5 minutes 1 second''', '''10000-01-01'''] loop
    perform pg_temp.as_admin(format(today_of, stamp), overall_id);
    perform pg_temp.expect(row_of || 'state=''waiting'' and ' || all_null, 1, array[grp, overall_id]);
  end loop;
  -- 返す時刻は DB の今で頭打ちにし、最終更新を未来に見せない。
  foreach stamp in array array['now() + interval ''1 second''', 'now() + interval ''5 minutes'''] loop
    perform pg_temp.as_admin(format(today_of, stamp), overall_id);
    perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and updated_at=now()', 1, array[grp, overall_id]);
    perform pg_temp.expect(shares || ' where updated_at > now()', 0, array[grp]);
  end loop;
  perform pg_temp.as_admin(format(today_of, 'now() - interval ''1 minute'''), overall_id);
  perform pg_temp.expect(row_of || 'state=''shared'' and updated_at=now() - interval ''1 minute''', 1, array[grp, overall_id]);
  perform pg_temp.as_admin(format(today_of, 'now()'), overall_id);
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and updated_at=now()', 1, array[grp, overall_id]);

  -- 本人の範囲は、承認済みの版で共有中なら同意が今も有効と返す。行の無い人は非公開で、同意は要らない。
  perform pg_temp.login(axes_id);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where group_id=$1 and scope=''axes'' and policy_version=''v-test''
    and confirmed_at is not null and consent_current', 1, array[grp]);
  perform pg_temp.login(hidden_id);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null) where group_id=$1 and scope=''hidden'' and policy_version is null
    and confirmed_at is null and consent_current', 1, array[grp]);

  -- 版を取り下げる（承認済みの表から消す）と、その版で始まった共有は止まる。範囲の行は残り、誰の読み出しでも非公開になる。
  perform pg_temp.as_admin('delete from fm_private.share_policy_versions');
  foreach actor in array array[owner_id, overall_id, axes_id, hidden_id] loop
    perform pg_temp.login(actor);
    perform pg_temp.expect(shares || ' where state=''hidden'' and ' || all_null, 5, array[grp]);
  end loop;
  -- 本人には、もう一度同意が要ることを返す。ほかの人の範囲は、本人の関数からも見えない。
  perform pg_temp.login(axes_id);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''axes'' and policy_version=''v-test''', 1);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''axes'' and policy_version=''v-test''
    and not consent_current', 1, array[grp]);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null)', 1);
  perform pg_temp.login(owner_id);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''hidden'' and consent_current', 1, array[grp]);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null) where scope=''hidden'' and consent_current', 2);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null)', 2);
  -- 取り下げた版では新しく始められず、非公開への変更は通る。
  perform pg_temp.login(waiting_id);
  perform pg_temp.expect(set_share, 0, array[grp], not_approved, 'overall');
  perform fm_group_set_share(grp, 'hidden', null);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''hidden''', 1);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''hidden'' and consent_current', 1, array[grp]);
  -- 承認済みの新しい版で選び直すと（もう一度の同意）、共有が戻る。
  perform pg_temp.as_admin('insert into fm_private.share_policy_versions values (''v-next'', now())');
  perform pg_temp.login(overall_id);
  perform fm_group_set_share(grp, 'overall', 'v-next');
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''overall'' and policy_version=''v-next''
    and consent_current', 1, array[grp]);
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band is null and updated_at=now()', 1, array[grp, overall_id]);
  perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, axes_id]);
  -- 取り下げた版を同じ名前で承認し直しても、承認より前の同意では戻らない。本人が選び直すまで非公開のまま。
  -- 承認の時刻は DB が付けるので、過去の時刻を書いて入れ直しても、過去の時刻に書き換えても同じ。
  foreach stamp in array array[
    'insert into fm_private.share_policy_versions values (''v-test'', now() - interval ''1 day'')',
    'update fm_private.share_policy_versions set approved_at = now() - interval ''1 day'' where version = ''v-test''',
    'update fm_private.share_policy_versions set approved_at = ''-infinity'' where version = ''v-test'''] loop
    perform pg_temp.as_admin(stamp);
    foreach actor in array array[owner_id, axes_id] loop
      perform pg_temp.login(actor);
      perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, axes_id]);
    end loop;
    perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''axes'' and policy_version=''v-test''
      and not consent_current', 1, array[grp]);
  end loop;
  perform fm_group_set_share(grp, 'axes', 'v-test');
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''axes'' and policy_version=''v-test''
    and confirmed_at > now() and consent_current', 1, array[grp]);
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band=''high'' and schedule_band=''low''',
    1, array[grp, axes_id]);
  -- 値の変わらない更新では承認の時刻が動かず、有効な同意は止まらない。
  perform pg_temp.as_admin('update fm_private.share_policy_versions set approved_at = approved_at, version = version');
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good''', 1, array[grp, axes_id]);
  -- 同意より前に承認した別の版を、取り下げた版の名前に付け替えても、承認し直しとして扱い、古い同意は戻らない。
  perform pg_temp.as_admin('insert into fm_private.share_policy_versions values (''v-rename'', now())');
  perform pg_temp.login(axes_id);
  perform fm_group_set_share(grp, 'axes', 'v-test');
  perform pg_temp.as_admin('delete from fm_private.share_policy_versions where version = ''v-test''');
  perform pg_temp.as_admin('update fm_private.share_policy_versions set version = ''v-test'' where version = ''v-rename''');
  foreach actor in array array[owner_id, axes_id] loop
    perform pg_temp.login(actor);
    perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, axes_id]);
  end loop;
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''axes'' and policy_version=''v-test''
    and not consent_current', 1, array[grp]);
  perform fm_group_set_share(grp, 'axes', 'v-test');
  perform pg_temp.expect('select 1 from fm_group_my_shares($1) where scope=''axes'' and consent_current', 1, array[grp]);

  -- 本人以外の範囲の行と点数は、表から直接は読めない。表への直接の書き込みも通らない。
  perform pg_temp.login(owner_id);
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);
  perform pg_temp.expect('select 1 from fm_condition_daily where user_id=$1', 0, array[axes_id]);
  perform pg_temp.login(axes_id);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''axes'' and policy_version=''v-test'' and confirmed_at is not null', 1);
  perform pg_temp.expect('insert into fm_group_share_preferences(group_id,user_id,scope) values ($1,$2,''hidden'')', 0, array[other, axes_id], denied);
  perform pg_temp.expect('update fm_group_share_preferences set scope=''overall''', 0, '{}', denied);
  perform pg_temp.expect('delete from fm_group_share_preferences', 0, '{}', denied);
  perform pg_temp.expect('select 1 from fm_private.share_policy_versions', 0, '{}', denied);
  perform pg_temp.expect('insert into fm_private.share_policy_versions values (''v-self'', now())', 0, '{}', denied);
  perform pg_temp.expect('delete from fm_private.share_policy_versions', 0, '{}', denied);

  -- グループ外・承認待ち・匿名は読めず、範囲も選べない。非公開への変更は誰でも通る。
  -- 承認されていない版でも 42501 で断り、版が承認済みかどうかを漏らさない。
  foreach actor in array array[outsider, pending_id] loop
    perform pg_temp.login(actor);
    perform pg_temp.expect(shares, 0, array[grp], denied);
    perform pg_temp.expect(set_share, 0, array[grp], denied, 'overall');
    perform pg_temp.expect('select fm_group_set_share($1,''overall'',''v-other'')', 0, array[grp], denied);
    perform pg_temp.expect('select 1 from fm_group_my_shares($1)', 0, array[grp]);
    perform fm_group_set_share(grp, 'hidden', 'v-test');
  end loop;
  perform pg_temp.login(axes_id);
  perform set_config('request.jwt.claims', '{"is_anonymous":true}', true);
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null)', 0, '{}', denied);
  perform pg_temp.expect(shares, 0, array[grp], denied);
  perform pg_temp.expect(set_share, 0, array[grp], denied, 'hidden');
  perform pg_temp.expect('select fm_group_hide_all_shares()', 0, '{}', denied);
  perform set_config('request.jwt.claims', '{}', true);

  -- 非公開への変更は次の呼び出しから効く。すべて非公開は本人の全グループに及ぶ。
  perform fm_group_set_share(grp, 'hidden', null);
  perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, axes_id]);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''hidden'' and policy_version is null and confirmed_at is null', 1);
  perform pg_temp.login(owner_id);
  reset role;
  token := fm_group_issue_invite(other);
  set local role authenticated;
  perform pg_temp.login(overall_id);
  perform fm_group_accept_invite(token);
  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(other, overall_id);
  perform pg_temp.login(overall_id);
  perform fm_group_set_share(other, 'axes', 'v-test');
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope<>''hidden''', 2);
  -- 同じ人でも、グループごとに選んだ範囲の形で出る。
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band is null and schedule_band is null',
    1, array[grp, overall_id]);
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band=''high'' and schedule_band=''low''',
    1, array[other, overall_id]);
  perform fm_group_hide_all_shares();
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''hidden''', 2);
  perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, overall_id]);
  perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[other, overall_id]);

  -- 版ごとの許す範囲。空・未知の値・null の版は入れられない。
  foreach stamp in array array['array[]::text[]', 'array[''all'']', 'array[''overall'',''hidden'']', 'null'] loop
    perform pg_temp.expect('select pg_temp.as_admin(format(''insert into fm_private.share_policy_versions values (''''v-bad'''', now(), %s)'', $4))',
      0, '{}', array['23514', '23502'], stamp);
  end loop;
  -- 'overall' だけを許す版では、'axes' を選べず（FMC02）、行も書かれない。'overall' と非公開は通る。
  perform pg_temp.as_admin('insert into fm_private.share_policy_versions (version, approved_at, scopes) values (''v-overall'', now(), array[''overall''])');
  perform pg_temp.login(axes_id);
  perform pg_temp.expect('select fm_group_set_share($1,''axes'',''v-overall'')', 0, array[grp], array['FMC02']);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where scope=''hidden''', 1);
  perform pg_temp.expect('select fm_group_set_share($1,''axes'',''v-other'')', 0, array[grp], not_approved);
  perform pg_temp.expect('select fm_group_set_share($1,''all'',''v-overall'')', 0, array[grp], invalid);
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',null)', 0, array[grp], invalid);
  perform fm_group_set_share(grp, 'overall', 'v-overall');
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band is null and schedule_band is null',
    1, array[grp, axes_id]);
  -- 範囲の行が 'axes' のまま版が許さないとき（管理者の直接の書き込み）も、軸の段階は返さない。
  perform pg_temp.as_admin(format('update public.fm_group_share_preferences set scope=''axes'' where user_id=%L and group_id=%L',
    axes_id, grp));
  perform pg_temp.expect(row_of || 'state=''shared'' and level=''good'' and sleep_band is null and schedule_band is null',
    1, array[grp, axes_id]);
  perform pg_temp.login(axes_id);
  perform fm_group_set_share(grp, 'hidden', 'v-overall');
  perform pg_temp.as_admin('delete from fm_private.share_policy_versions where version = ''v-overall''');
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, axes_id]);

  -- 脱退・取り外しで行が消え、再参加は非公開から始まる。
  perform pg_temp.login(overall_id);
  perform fm_group_set_share(grp, 'overall', 'v-test');
  perform pg_temp.login(waiting_id);
  perform fm_group_set_membership(grp, waiting_id, 'left');
  perform pg_temp.expect('select 1 from fm_group_share_preferences', 0);
  perform pg_temp.expect(shares, 0, array[grp], denied);
  perform pg_temp.login(owner_id);
  perform fm_group_set_membership(grp, overall_id, 'removed');
  perform pg_temp.login(overall_id);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where group_id=$1', 0, array[grp]);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where group_id=$1', 1, array[other]);
  perform pg_temp.login(owner_id);
  reset role;
  token := fm_group_issue_invite(grp);
  set local role authenticated;
  foreach actor in array array[overall_id, waiting_id] loop
    perform pg_temp.login(actor);
    perform fm_group_accept_invite(token);
    perform pg_temp.login(owner_id);
    perform fm_group_approve_membership(grp, actor);
    perform pg_temp.expect(row_of || 'state=''hidden'' and ' || all_null, 1, array[grp, actor]);
  end loop;

  -- 停止したグループは誰も読めず、範囲の行も消える。所属は active のまま残るが、本人の範囲の一覧からも外れる。
  perform pg_temp.login(overall_id);
  perform fm_group_set_share(other, 'overall', 'v-test');
  perform pg_temp.expect('select 1 from fm_group_my_shares(null) where group_id in ($1,$2)', 2, array[grp, other]);
  perform pg_temp.login(owner_id);
  update fm_group_groups set status = 'stopped' where id = other;
  perform pg_temp.expect(shares, 0, array[other], denied);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1)', 0, array[other]);
  perform pg_temp.login(overall_id);
  perform pg_temp.expect(shares, 0, array[other], denied);
  perform pg_temp.expect('select 1 from fm_group_memberships where group_id=$1 and user_id=$2 and status=''active''', 1, array[other, overall_id]);
  perform pg_temp.expect('select 1 from fm_group_my_shares($1)', 0, array[other]);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null) where group_id=$1', 0, array[other]);
  perform pg_temp.expect('select 1 from fm_group_my_shares(null) where group_id=$1', 1, array[grp]);
  perform pg_temp.expect(set_share, 0, array[other], denied, 'overall');
  perform pg_temp.expect('select fm_group_set_share($1,''overall'',''v-other'')', 0, array[other], denied);
  perform pg_temp.expect('select 1 from fm_group_share_preferences where group_id=$1', 0, array[other]);
end $$;
reset role;

-- 今日は 4 時区切り（Asia/Tokyo）。backend/rhythm の planDateFor のテストと同じ時刻で固定する。
select pg_temp.expect('select 1 where fm_private.group_plan_day($4::timestamptz) = ''2026-11-02''', 1, '{}', '{}', '2026-11-03T01:30:00+09:00');
select pg_temp.expect('select 1 where fm_private.group_plan_day($4::timestamptz) = ''2026-11-02''', 1, '{}', '{}', '2026-11-03T03:59:59+09:00');
select pg_temp.expect('select 1 where fm_private.group_plan_day($4::timestamptz) = ''2026-11-03''', 1, '{}', '{}', '2026-11-03T04:00:00+09:00');
select pg_temp.expect('select 1 where fm_private.group_plan_day($4::timestamptz) = ''2026-11-03''', 1, '{}', '{}', '2026-11-03T06:00:00+09:00');
select pg_temp.expect('select 1 where fm_private.group_plan_day($4::timestamptz) = ''2026-11-03''', 1, '{}', '{}', '2026-11-02T21:00:00Z');

-- 戻りの列と関数の本文に、点数と回復の軸が出てこない。日付は引数に取らない。
select pg_temp.expect('select 1 from pg_proc where oid=''public.fm_group_condition_shares(uuid)''::regprocedure
  and (pg_get_function_result(oid) ~* ''score|recovery'' or prosrc ~* ''score|recovery|\*'')', 0);
select pg_temp.expect('select 1 from pg_proc where proname=''fm_group_condition_shares''', 1);
select pg_temp.expect('select 1 from unnest(array[''fm_group_condition_shares(uuid)'',''fm_group_set_share(uuid,text,text)'',
  ''fm_group_hide_all_shares()'',''fm_group_my_shares(uuid)'',''fm_private.group_plan_day(timestamptz)'']) as f
  where has_function_privilege(''anon'',f,''execute'')', 0);
select pg_temp.expect('select 1 where has_function_privilege(''authenticated'',''fm_group_my_shares(uuid)'',''execute'')', 1);
select pg_temp.expect('select 1 from pg_proc where oid=''public.fm_group_my_shares(uuid)''::regprocedure
  and prosecdef and proconfig = array[''search_path=""'']', 1);
select pg_temp.expect('select 1 where has_function_privilege(''authenticated'',''fm_private.group_plan_day(timestamptz)'',''execute'')', 0);
select pg_temp.expect('select 1 where has_table_privilege(''anon'',''fm_group_share_preferences'',''select'')
  or has_table_privilege(''authenticated'',''fm_group_share_preferences'',''insert,update,delete'')', 0);
select pg_temp.expect('select 1 from pg_policies where tablename=''fm_condition_daily''', 1);
select pg_temp.expect('select 1 from pg_class where oid=''fm_private.share_policy_versions''::regclass and relrowsecurity', 1);
select pg_temp.expect('select 1 from pg_policies where schemaname=''fm_private'' and tablename=''share_policy_versions''', 0);
select pg_temp.expect('select 1 from unnest(array[''anon'',''authenticated'']) as r
  where has_table_privilege(r,''fm_private.share_policy_versions'',''select,insert,update,delete,truncate,references,trigger'')', 0);
-- 承認の時刻は、書いた値（now() や過去の時刻）ではなく、DB が承認した時刻になっている。
select pg_temp.expect('select 1 from fm_private.share_policy_versions', 2);
select pg_temp.expect('select 1 from fm_private.share_policy_versions where approved_at <= now()', 0);
-- scopes を省いて入れた版は、今までどおり両方の範囲を許す。
select pg_temp.expect('select 1 from fm_private.share_policy_versions where scopes = array[''overall'',''axes'']', 2);
select pg_temp.expect('select 1 from pg_proc where oid=''fm_private.stamp_policy_approval()''::regprocedure
  and prosecdef and proconfig = array[''search_path=""'']', 1);
select pg_temp.expect('select 1 from unnest(array[''public'',''anon'',''authenticated'']) as r
  where has_function_privilege(r,''fm_private.stamp_policy_approval()'',''execute'')', 0);

-- アカウントの削除で範囲の行も消える。
select pg_temp.expect('select 1 from fm_group_share_preferences where user_id=md5(''share-axes'')::uuid', 1);
delete from auth.users where id = md5('share-axes')::uuid;
select pg_temp.expect('select 1 from fm_group_share_preferences where user_id=md5(''share-axes'')::uuid', 0);
rollback;
