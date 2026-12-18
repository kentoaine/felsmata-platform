\set ON_ERROR_STOP on
begin;
insert into auth.users select md5(actor)::uuid from unnest(array['owner','author','assignee','member','outsider']) actor;
insert into public.fm_profiles (user_id, onboarded_at)
  select md5(actor)::uuid, now() from unnest(array['author','assignee','member']) actor;
set local role authenticated;
create function pg_temp.login(person uuid) returns text language sql as
$$ select set_config('request.jwt.claim.sub', person::text, true) $$;

-- SELECT/更新の件数と、拒否として許容する SQLSTATE を各ケースで明示する。
create function pg_temp.expect(cmd text, wanted int, ids uuid[] default '{}', errors text[] default '{}',
    input text default null, error_message text default null)
returns void language plpgsql as $$
declare actual int;
begin
  begin
    execute cmd using ids[1], ids[2], ids[3], input;
    get diagnostics actual = row_count;
  exception when others then
    if wanted <> 0 or not (sqlstate = any(errors)) or (error_message is not null and sqlerrm <> error_message) then raise; end if;
    return;
  end;
  if actual <> wanted then raise exception '%: 期待 % 件、結果 % 件', cmd, wanted, actual; end if;
end $$;

do $$
declare
  owner_id uuid := md5('owner')::uuid; author_id uuid := md5('author')::uuid;
  assignee uuid := md5('assignee')::uuid; member_id uuid := md5('member')::uuid;
  outsider uuid := md5('outsider')::uuid; grp uuid := gen_random_uuid(); second_group uuid := gen_random_uuid();
  shared_owners_group uuid := gen_random_uuid();
  kind uuid; other_kind uuid; personal uuid; team uuid; revoked uuid; issued_id uuid; actor uuid; departure text; relation text;
  denied text[] := array['42501']; invalid text[] := array['23514'];
  change_status text := 'update fm_group_tasks set status=case status when ''todo'' then ''doing'' when ''doing'' then ''done'' else ''todo'' end where id=$1';
  assign text := 'insert into fm_group_task_assignments(task_id,user_id) values ($1,$2)';
  distribute text := 'select fm_group_assign_task($1,$2,$3,true)';
  add_task text := 'insert into fm_group_tasks(group_id,type_id,scope,title) values ($1,$2,''team'',''チーム'')';
  token text; expired_token text; revoked_token text; other_token text; token_hash text;
  preview text := 'select fm_group_invite_preview($4)';
  accept_invite text := 'select fm_group_accept_invite(p_token => $4)';
  issue_invite text := 'select fm_group_issue_invite($1,$4::interval)';
  approve text := 'select fm_group_approve_membership($1,$2)';
  activate text := 'select fm_group_set_membership($1,$2,''active'')';
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, 'グループA');
  perform fm_group_create(grp, 'グループA');
  perform fm_group_create(second_group, 'グループB');
  perform pg_temp.expect('select id from fm_group_groups', 2);
  perform pg_temp.expect('select user_id from fm_group_memberships where role=''owner'' and status=''active''', 2);
  perform pg_temp.expect('select fm_group_create(gen_random_uuid(),'''')', 0, '{}', invalid);
  perform pg_temp.expect('select fm_group_create(gen_random_uuid(),repeat(''名'',41))', 0, '{}', invalid);
  perform pg_temp.expect('select fm_group_set_membership($1,$2,''left'')', 0, array[grp, owner_id], denied);
  perform pg_temp.expect('select name from fm_group_task_types where group_id=$1 and name in (''その他'',''宿題'',''定例'',''緊急'')', 4, array[grp]);
  select id into strict other_kind from fm_group_task_types where group_id=second_group and name='定例';
  insert into fm_group_task_types(group_id,name) values (grp,'新種類') returning id into strict kind;
  update fm_group_task_types set name='変更後' where id=kind returning id into strict kind;
  perform pg_temp.expect('update fm_group_task_types set name=repeat(''種'',41) where id=$1', 0, array[kind], invalid);
  perform pg_temp.expect('update fm_group_task_types set color_token=''unlisted'' where id=$1', 0, array[kind], invalid);
  perform pg_temp.expect('select 1 where has_any_column_privilege(''fm_group_invites'',''insert'')', 0);
  perform pg_temp.expect('insert into fm_group_invites(group_id,token_hash) values ($1,repeat(''a'',64))', 0, array[grp], denied);
  perform pg_temp.expect(issue_invite, 0, array[grp], denied, '1 day', 'permission denied for function fm_group_issue_invite');
  reset role;
  perform pg_temp.expect(issue_invite, 0, array[grp], array['22023'], '31 days');
  perform pg_temp.expect(issue_invite, 0, array[grp], array['22023'], '0 days');
  perform pg_temp.expect(issue_invite, 0, array[grp], array['22023'], '-1 day');
  perform pg_temp.expect(issue_invite, 0, array[grp], array['22023'], null);
  revoked_token := fm_group_issue_invite(grp);
  set local role authenticated;
  update fm_group_invites set revoked_at=now() where group_id=grp returning id into strict revoked;
  reset role;
  expired_token := fm_group_issue_invite(grp, interval '1 microsecond');
  other_token := fm_group_issue_invite(second_group);
  set local role authenticated;
  select link.id into strict issued_id from fm_group_issue_invite_link(grp) link;
  perform pg_temp.expect('select id, created_at, expires_at from fm_group_invites where id=$1 and revoked_at is null', 1, array[issued_id]);
  select link.token into strict token from fm_group_issue_invite_link(grp) link;
  perform pg_temp.expect('select id from fm_group_invites where id=$1 and revoked_at is not null', 1, array[issued_id]);
  perform pg_temp.expect('select 1 where fm_group_invite_preview($4)=''グループB''', 1, '{}', '{}', other_token);
  token_hash := encode(sha256(convert_to(token,'UTF8')),'hex');
  perform set_config('test.invite_hash',token_hash,true);
  perform pg_temp.expect('update fm_group_invites set revoked_at=null where id=$1', 0, array[revoked], denied);
  perform pg_temp.expect('select id from fm_group_invites', 5);
  perform pg_temp.expect('select token_hash from fm_group_invites', 0, '{}', denied);
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  perform pg_temp.expect('select 1 where fm_group_role($1) is not null', 0, array[grp]);
  perform pg_temp.expect('select user_id from fm_group_memberships', 0);
  perform pg_temp.expect('select fm_group_create(gen_random_uuid(),''匿名'')', 0, '{}', denied);
  reset role;
  perform pg_temp.expect(issue_invite, 0, array[grp], denied, '1 day');
  set local role authenticated;
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token);
  perform pg_temp.expect(preview, 0, '{}', denied, token);
  perform set_config('request.jwt.claims','{}',true);
  perform pg_temp.login(outsider);
  perform pg_temp.expect('select 1 where fm_group_invite_preview($4)=''グループA''', 1, '{}', '{}', token);
  perform pg_temp.expect(preview, 0, '{}', denied, expired_token, 'invite expired');
  perform pg_temp.expect(preview, 0, '{}', denied, revoked_token, 'invite revoked');
  perform pg_temp.expect(preview, 0, '{}', denied, token_hash);
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token, 'app required');
  insert into fm_profiles (user_id) values (outsider);
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token, 'app required');
  perform pg_temp.expect('select user_id from fm_group_memberships where group_id=$1', 0, array[grp]);
  update fm_profiles set onboarded_at=now() where user_id=outsider;
  perform pg_temp.expect('select * from fm_group_issue_invite_link($1)', 0, array[grp], denied);
  perform pg_temp.login(author_id);
  perform pg_temp.expect('select fm_group_accept_invite(p_token_hash => $4)', 0, '{}', array['42883'], token_hash);
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token_hash);
  perform pg_temp.expect(accept_invite, 0, '{}', denied, expired_token, 'invite expired');
  perform pg_temp.expect(accept_invite, 0, '{}', denied, revoked_token, 'invite revoked');
  foreach actor in array array[author_id, assignee, member_id] loop
    perform pg_temp.login(actor);
    if fm_group_accept_invite(p_token => token) is distinct from 'active' then raise exception '初期設定ではそのまま参加すること'; end if;
    perform pg_temp.login(owner_id);
    perform pg_temp.expect('select user_id from fm_group_memberships where group_id=$1 and user_id=$2 and status=''active'' and joined_at is not null', 1, array[grp,actor]);
  end loop;
  if fm_group_accept_invite(p_token => token) is distinct from 'active' then raise exception 'アプリ未利用の在籍中の owner は active を返すこと'; end if;
  perform pg_temp.login(author_id);
  insert into fm_group_tasks(group_id,type_id,scope,title,start_at,due_at)
    values (grp,kind,'team',repeat('題',120),'2026-12-10','2026-12-10') returning id into strict team;
  insert into fm_group_tasks(group_id,type_id,scope,title) values (grp,kind,'personal','私') returning id into strict personal;
  perform pg_temp.expect('select user_id from fm_group_task_assignments where task_id=$1 and user_id=$2', 1, array[personal,author_id]);
  perform pg_temp.expect(change_status, 1, array[team]);
  perform pg_temp.expect(change_status, 1, array[personal]);
  perform pg_temp.expect('select id from fm_group_tasks where status=''doing''', 2);
  perform pg_temp.expect('update fm_group_tasks set start_at=due_at+1 where id=$1', 0, array[team], invalid);
  perform pg_temp.expect('update fm_group_tasks set title='''' where id=$1', 0, array[team], invalid);
  perform pg_temp.expect('update fm_group_tasks set title=repeat(''題'',121) where id=$1', 0, array[team], invalid);
  perform pg_temp.expect(add_task, 0, array[grp,other_kind], array['23503']);
  perform pg_temp.expect('select fm_group_assign_task($1,$2,$3)', 0, array[second_group,team,member_id], denied);
  perform fm_group_assign_task(grp,team,member_id);
  perform pg_temp.expect(distribute, 0, array[grp,team,assignee], array['PT409']);
  perform pg_temp.expect(distribute, 0, array[grp,personal,assignee], array['PT409']);
  perform pg_temp.expect('delete from fm_group_task_assignments where task_id=$1 and user_id=$2', 1, array[team,member_id]);
  perform pg_temp.login(member_id);
  perform pg_temp.expect(distribute, 0, array[grp,team,outsider], array['23503']);
  perform pg_temp.expect(distribute, 1, array[grp,team,author_id]);
  perform pg_temp.login(author_id);
  perform pg_temp.expect(assign, 1, array[team,assignee]);
  perform pg_temp.expect('delete from fm_group_task_assignments where task_id=$1 and user_id=$2', 1, array[team,author_id]);
  perform pg_temp.expect(assign, 0, array[team,outsider], array['23503']);
  perform pg_temp.expect(assign, 0, array[personal,assignee], denied);
  perform pg_temp.login(assignee);
  perform pg_temp.expect(change_status, 1, array[team]);
  perform pg_temp.expect('select id from fm_group_tasks where id=$1 and status=''done''', 1, array[team]);
  perform pg_temp.expect('delete from fm_group_task_assignments where task_id=$1', 1, array[team]);
  perform pg_temp.expect(distribute, 0, array[grp,team,member_id], array['PT409']);
  perform fm_group_assign_task(grp,team,assignee);
  perform pg_temp.expect('update fm_group_tasks set title=''変更'',status=''todo'' where id=$1', 0, array[team], denied);
  perform pg_temp.login(member_id);
  perform pg_temp.expect('select id from fm_group_tasks', 2);
  perform pg_temp.expect('select fm_group_set_join_approval($1,''required'')', 0, array[grp], denied);
  perform pg_temp.expect(change_status, 0, array[team], denied);
  perform pg_temp.expect('insert into fm_group_task_types(group_id,name) values ($1,''追加'')', 0, array[grp], denied);
  perform pg_temp.expect('update fm_group_task_types set name=''変更'' where id=$1', 0, array[kind], denied);
  perform pg_temp.expect('delete from fm_group_task_types where id=$1', 0, array[kind], denied);
  perform pg_temp.expect('select id from fm_group_invites', 0);
  perform pg_temp.expect('insert into fm_group_invites(group_id,token_hash) values ($1,repeat(''a'',64))', 0, array[grp], denied);
  reset role;
  perform pg_temp.expect(issue_invite, 0, array[grp], denied, '1 day');
  set local role authenticated;
  perform pg_temp.expect('update fm_group_groups set name=''別名'' where id=$1', 0, array[grp], denied);
  perform pg_temp.expect('update fm_group_memberships set role=''owner'' where user_id=$1', 0, array[member_id], denied);
  perform pg_temp.expect('select fm_group_set_role($1,$2,''owner'')', 0, array[grp,member_id], denied);
  perform pg_temp.expect('select fm_group_approve_membership($1,$2)', 0, array[grp,member_id], denied);
  perform pg_temp.expect('insert into fm_group_tasks(group_id,type_id,scope,title,created_by) values ($1,$2,''personal'',''私'',$3)', 0,
    array[grp,kind,author_id], denied);
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(change_status, 1, array[team]);
  perform pg_temp.expect('select id from fm_group_tasks where id=$1 and status=''todo''', 1, array[team]);
  perform pg_temp.expect(change_status, 0, array[personal], denied);
  perform pg_temp.expect('update fm_group_tasks set title=''変更'' where id=$1', 0, array[personal], denied);
  perform pg_temp.expect('delete from fm_group_tasks where id=$1', 0, array[personal], denied);
  perform pg_temp.expect('delete from fm_group_task_assignments where task_id=$1', 0, array[personal], denied);
  delete from fm_group_task_types where id=kind;
  select id into strict kind from fm_group_task_types where group_id=grp and name='その他';
  perform pg_temp.expect('select id from fm_group_tasks where type_id=$1', 2, array[kind]);
  perform pg_temp.expect('update fm_group_task_types set name=''別名'' where group_id=$1 and id=$2', 0, array[grp,kind], invalid);
  perform pg_temp.expect('delete from fm_group_task_types where group_id=$1 and id=$2', 0, array[grp,kind]);

  -- 所属なし・取り外し・再申請・自主脱退のそれぞれで、同じ読み書きが閉じる。
  foreach departure in array array['outsider','removed','pending','left'] loop
    perform pg_temp.login(owner_id);
    if departure='removed' then
      perform pg_temp.expect(assign, 1, array[team,author_id]);
      perform fm_group_set_membership(grp,author_id,'removed');
    elsif departure='left' then
      perform fm_group_set_membership(grp,author_id,'active');
      perform pg_temp.expect(assign, 1, array[team,author_id]);
      perform pg_temp.login(author_id);
      perform fm_group_set_membership(grp,author_id,'left');
    end if;
    perform pg_temp.login(case when departure='outsider' then outsider else author_id end);
    if departure='pending' then
      perform pg_temp.expect(accept_invite, 1, '{}', '{}', token);
      perform pg_temp.expect(accept_invite, 1, '{}', '{}', token);
    end if;
    if departure in ('removed','pending') then
      perform pg_temp.expect(activate, 0, array[grp,author_id], denied);
      perform pg_temp.expect(approve, 0, array[grp,author_id], denied);
    end if;
    perform pg_temp.expect('select user_id from fm_group_memberships', case when departure='outsider' then 0 else 1 end);
    if departure<>'outsider' then
      perform pg_temp.expect('select user_id from fm_group_memberships where user_id=auth.uid() and status=$4', 1, '{}', '{}', departure);
    end if;
    foreach relation in array array['fm_group_groups','fm_group_invites','fm_group_task_types','fm_group_tasks','fm_group_task_assignments'] loop
      perform pg_temp.expect(format('select 1 from %I',relation), 0);
    end loop;
    perform pg_temp.expect(add_task, 0, array[grp,kind], denied);
    perform pg_temp.expect(distribute, 0, array[grp,team,member_id], denied);
    perform pg_temp.expect(change_status, 0, array[team], denied);
    perform pg_temp.login(member_id);
    perform pg_temp.expect('select user_id from fm_group_memberships where group_id=$1 and user_id=$2', 1, array[grp,assignee]);
    if departure<>'outsider' then
      perform pg_temp.expect('select user_id from fm_group_memberships where group_id=$1 and user_id=$2', 0, array[grp,author_id]);
    end if;
    perform pg_temp.login(owner_id);
    if departure<>'outsider' then
      perform pg_temp.expect(format('select user_id from fm_group_memberships where user_id=$1 and status=%L',departure), 1, array[author_id]);
      perform pg_temp.expect('select id from fm_group_tasks where id=$1', 0, array[personal]);
      perform pg_temp.expect('select user_id from fm_group_task_assignments where task_id=$1', 0, array[personal]);
      perform pg_temp.expect('select user_id from fm_group_task_assignments where task_id=$1 and user_id=$2', 0, array[team,author_id]);
      perform pg_temp.expect('select user_id from fm_group_task_assignments where task_id=$1 and user_id=$2', 1, array[team,assignee]);
    end if;
  end loop;
  perform pg_temp.login(author_id);
  if fm_group_accept_invite(token) is distinct from 'active' then raise exception '自主脱退後は再参加できること'; end if;
  perform pg_temp.login(owner_id);
  perform fm_group_set_join_approval(grp, 'required');
  if fm_group_accept_invite(token) is distinct from 'active' then raise exception '承認ありでも在籍中の所属は維持すること'; end if;
  reset role;
  other_token := fm_group_issue_invite(second_group, interval '30 days');
  set local role authenticated;
  perform pg_temp.login(outsider);
  perform fm_group_accept_invite(other_token);
  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(second_group,outsider);
  perform pg_temp.login(outsider);
  perform pg_temp.expect(add_task, 1, array[second_group,other_kind]);
  perform pg_temp.expect('select id from fm_group_groups where id=$1', 0, array[grp]);
  perform pg_temp.expect('select id from fm_group_tasks where group_id=$1', 0, array[grp]);
  perform pg_temp.expect('select user_id from fm_group_memberships where group_id=$1', 0, array[grp]);
  perform pg_temp.expect(add_task, 0, array[grp,kind], denied);
  perform pg_temp.expect(change_status, 0, array[team], denied);
  if fm_group_accept_invite(token) is distinct from 'pending' then raise exception '承認ありの招待は承認待ちであること'; end if;
  perform pg_temp.login(owner_id);
  perform fm_group_set_join_approval(grp,'none');
  perform pg_temp.login(outsider);
  update fm_profiles set onboarded_at=null where user_id=outsider;
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token, 'app required');
  update fm_profiles set onboarded_at=now() where user_id=outsider;
  if fm_group_accept_invite(token) is distinct from 'active' then raise exception '通常の承認待ちは承認なしに変更後に参加できること'; end if;
  perform pg_temp.login(owner_id);
  perform fm_group_set_membership(grp,outsider,'removed');
  perform pg_temp.login(outsider);
  if fm_group_accept_invite(token) is distinct from 'pending' then raise exception '取り外し後は再承認が必要'; end if;
  perform pg_temp.login(owner_id);
  perform pg_temp.expect('select fm_group_set_role($1,$2,''owner'')', 0, array[grp,outsider], denied);
  perform pg_temp.expect('select fm_group_set_role($1,$2,''member'')', 0, array[grp,owner_id], denied);
  perform fm_group_set_role(grp,assignee,'owner');
  perform fm_group_set_membership(grp,owner_id,'active');
  perform fm_group_approve_membership(grp,owner_id);
  perform pg_temp.expect('select 1 where fm_group_role($1)=''owner''', 1, array[grp]);
  perform fm_group_set_membership(grp,owner_id,'left');
  perform pg_temp.expect('select group_id from fm_group_memberships where group_id=$1 and user_id=$2 and role=''owner'' and status=''active''', 1,
    array[second_group,owner_id]);
  perform fm_group_create(shared_owners_group,'グループC');
  reset role;
  other_token := fm_group_issue_invite(shared_owners_group);
  set local role authenticated;
  perform pg_temp.login(assignee);
  perform fm_group_accept_invite(other_token);
  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(shared_owners_group,assignee);
  perform fm_group_set_role(shared_owners_group,assignee,'owner');
  perform pg_temp.login(assignee);
  update fm_group_groups set status='stopped' where id=grp;
  perform pg_temp.expect(distribute, 0, array[grp,team,member_id], denied);
  perform pg_temp.expect(preview, 0, '{}', denied, token);
  reset role;
  perform pg_temp.expect(issue_invite, 0, array[grp], denied, '1 day');
  set local role authenticated;
  perform pg_temp.expect('select fm_group_set_membership($1,$2,''removed'')', 0, array[grp,member_id], denied);
  perform pg_temp.expect(approve, 0, array[grp,outsider], denied);
  perform pg_temp.login(member_id);
  perform pg_temp.expect('select id from fm_group_tasks where id=$1', 1, array[team]);
  perform pg_temp.expect(add_task, 0, array[grp,kind], denied);
  perform pg_temp.expect(accept_invite, 0, '{}', denied, token);
end $$;
reset role;
select pg_temp.expect('select id from fm_group_invites where token_hash=current_setting(''test.invite_hash'') and expires_at-created_at=interval ''7 days''', 1);
select pg_temp.expect('select 1 where to_regprocedure(''fm_group_set_membership(uuid,uuid,text,text)'') is not null', 0);
select pg_temp.expect('update fm_group_invites set expires_at=created_at+interval ''31 days''', 0, '{}', array['23514']);
select pg_temp.expect('select i.id from fm_group_invites i join fm_group_groups g on g.id=i.group_id where g.name=''グループA'' and i.revoked_at is null', 0);
delete from auth.users where id=md5('owner')::uuid;
select pg_temp.expect('select id from fm_group_groups where name=''グループB'' and status=''stopped''', 1);
select pg_temp.expect('select id from fm_group_groups where name=''グループC'' and status=''active''', 1);
set local role anon;
select pg_temp.expect('select fm_group_assign_task(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),true)', 0, '{}', array['42501']);
select pg_temp.expect('select fm_group_accept_invite(p_token => ''placeholder'')', 0, '{}', array['42501']);
select pg_temp.expect('select 1 from unnest(array[''fm_group_accept_invite(text)'',''fm_group_invite_preview(text)'',''fm_group_issue_invite_link(uuid)'',''fm_group_issue_invite(uuid,interval)'',''fm_group_set_join_approval(uuid,text)''])
  as f where has_function_privilege(current_user,f,''execute'')', 0);
select pg_temp.expect('select count(id) from fm_group_groups', 0, '{}', array['42501']);
rollback;
