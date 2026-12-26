\set ON_ERROR_STOP on
begin;
create function pg_temp.item(p_kind text, p_statement text, p_structured jsonb default null, p_ref text default null) returns jsonb
language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('kind', p_kind, 'statement', p_statement, 'basis', 'user_said',
    'reference_hash', encode(sha256(convert_to(p_ref, 'UTF8')), 'hex')))
    || case when p_structured is null then '{}' else jsonb_build_object('structured', p_structured) end
$$;
create function pg_temp.statuses(p jsonb) returns text[] language sql as $$
  select array_agg(e->>'status' order by n) from jsonb_array_elements(p) with ordinality x(e, n)
$$;
create function pg_temp.sign_in(p_name text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', md5(p_name)::uuid::text, true)
$$;
insert into auth.users values (md5('context-owner')::uuid), (md5('context-other')::uuid), (md5('context-limit')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope) values
  (md5('context-grant-1')::uuid, md5('context-owner')::uuid, 'client-1', '普段の AI', 'agent.example.invalid', 'schedule context'),
  (md5('context-grant-2')::uuid, md5('context-owner')::uuid, 'client-2', '別の AI', 'agent.example.invalid', 'schedule context'),
  (md5('context-grant-3')::uuid, md5('context-owner')::uuid, 'client-3', '以前の接続', 'agent.example.invalid', 'schedule'),
  (md5('context-grant-4')::uuid, md5('context-owner')::uuid, 'client-4', '不明な範囲', 'agent.example.invalid', 'schedule admin'),
  (md5('context-grant-5')::uuid, md5('context-limit')::uuid, 'client-5', '上限のテスト', 'agent.example.invalid', 'schedule context');
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  select md5('context-' || i), md5('context-grant-' || i)::uuid, 'access', now() + interval '1 hour' from generate_series(1, 5) i;

-- 受け取りの範囲、重複、不正、却下のあと。
do $$
declare
  evening jsonb := '{"weekdays":[3,5],"startMinute":1080,"endMinute":1320}';
  morning jsonb := '{"contextKind":"time","context":{"startMinute":360,"endMinute":660,"weekdays":null,"stance":"suits","load":"heavy"}}';
  dentist jsonb := jsonb_build_object('start', to_char(now() at time zone 'UTC' + interval '2 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'end', null);
  past jsonb := '{"start":"2020-01-01T09:00:00Z","end":null}';
  u uuid := md5('context-owner')::uuid;
  item public.fm_context_items%rowtype;
  r jsonb;
begin
  set local role anon;
  if public.fm_mcp_share_context(md5('context-3'), jsonb_build_array(pg_temp.item('project', '卒業研究の実験を進めている')))
    is distinct from '{"error":"insufficient_scope"}'::jsonb then raise exception '以前の接続から暮らしの候補を書けた'; end if;
  if not public.fm_mcp_auth(md5('context-3')) then raise exception '以前の接続が使えなくなった'; end if;
  if public.fm_mcp_auth(md5('context-4')) then raise exception '知らない範囲の接続が使えた'; end if;
  begin
    perform public.fm_mcp_share_context(md5('context-1'), (select jsonb_agg(pg_temp.item('project', '件数' || i)) from generate_series(1, 21) i));
    raise exception '21件を渡せた';
  exception when invalid_parameter_value then null; end;

  r := public.fm_mcp_share_context(md5('context-1'), jsonb_build_array(
    pg_temp.item('routine', '火・木の夜はバイト', evening, 'job') || '{"evidence":"火曜と木曜はバイト"}',
    pg_temp.item('routine', '火・木の 夜はバイト。', evening),
    pg_temp.item('preference', '集中するのは朝がいい', morning),
    pg_temp.item('commitment', '歯医者', dentist),
    pg_temp.item('work_style', '見出しから先に書く') || '{"evidence":"体 調の推測"}',
    pg_temp.item('project', '資料は別の班が作る'),
    pg_temp.item('project', '睡眠時間は23時半から7時'),
    null,
    pg_temp.item('project', '通院の予定がある'),
    pg_temp.item('project', '連絡先は 090 1234 5678'),
    pg_temp.item('preference', '夜は軽い作業がいい'),
    pg_temp.item('routine', '水曜は部活', '{"weekdays":[4,4],"startMinute":960,"endMinute":1080}'),
    pg_temp.item('routine', '水曜は部活', '{"weekdays":[4],"startMinute":960,"endMinute":960}'),
    pg_temp.item('project', '余分な形', evening),
    pg_temp.item('commitment', '終わった予定', past)
  ));
  if pg_temp.statuses(r) is distinct from array['created','duplicate','created','created','created','created','created',
      'invalid','invalid','invalid','invalid','invalid','invalid','invalid','invalid'] or r::text ~ 'statement|バイト|hash|"id"'
    then raise exception '渡した順の結果または返す項目が違う %', r; end if;
  if public.fm_mcp_schedule(md5('context-1'))::text ~ 'バイト' or public.fm_mcp_tasks(md5('context-1'))::text ~ 'バイト'
    then raise exception '確認前の候補が予定・タスクに出た'; end if;

  set local role authenticated;
  perform pg_temp.sign_in('context-other');
  if exists (select from public.fm_context_items) then raise exception '他人の候補を読めた'; end if;
  perform pg_temp.sign_in('context-owner');
  if exists (select from public.fm_context_items where status <> 'pending' or source <> 'mcp' or source_label <> '普段の AI')
    or exists (select from public.fm_memories) then raise exception '確認前の候補が確定した'; end if;
  select * into item from public.fm_context_items where kind = 'work_style';
  if item.evidence is not null then raise exception '残さない内容の抜粋が残った'; end if;
  begin
    update public.fm_context_items set status = 'accepted';
    raise exception '返事を通さずに受理できた';
  exception when insufficient_privilege then null; end;

  -- 却下した参照と同じ内容は、別の接続や言い換えからも戻らない。
  select * into item from public.fm_context_items where kind = 'routine';
  if item.evidence is distinct from '火曜と木曜はバイト' then raise exception '根拠の抜粋が残っていない'; end if;
  r := public.fm_reply_context(item.id, false);
  if r->>'status' is distinct from 'rejected' or r->>'evidence' is not null then raise exception '却下の結果が違う %', r; end if;
  set local role anon;
  r := public.fm_mcp_share_context(md5('context-1'), jsonb_build_array(pg_temp.item('routine', '週2回は夜に働く', evening, 'job')))
    || public.fm_mcp_share_context(md5('context-2'), jsonb_build_array(pg_temp.item('routine', '火・木の夜はバイト', evening)));
  if pg_temp.statuses(r) is distinct from array['duplicate','duplicate'] then raise exception '却下した候補が戻った %', r; end if;
  reset role;
  if (select count(*) from public.fm_context_items where user_id = u and status = 'pending') <> 5
    then raise exception '却下後の再提案で確認待ちが増えた'; end if;
end
$$;

-- 受理・取り消しは何度送っても1回分になる。
do $$
declare
  morning uuid; dentist uuid; style uuid; routine uuid; other uuid;
  r jsonb;
begin
  set local role authenticated;
  perform pg_temp.sign_in('context-owner');
  select id into morning from public.fm_context_items where kind = 'preference';
  select id into dentist from public.fm_context_items where kind = 'commitment';
  select id into style from public.fm_context_items where kind = 'work_style';
  select id into routine from public.fm_context_items where kind = 'routine';
  perform pg_temp.sign_in('context-other');
  if public.fm_reply_context(morning, true) is not null then raise exception '他人の候補に返事できた'; end if;
  perform pg_temp.sign_in('context-owner');
  if (select status from public.fm_context_items where id = morning) <> 'pending' then raise exception '他人の返事で状態が変わった'; end if;

  perform public.fm_reply_context(morning, true);
  r := public.fm_reply_context(morning, true);
  if r->>'status' is distinct from 'accepted' or (select count(*) from public.fm_memories where kind = 'long'
      and body = '集中するのは朝がいい' and context_kind = 'time' and (context->>'startMinute')::int = 360) <> 1
    then raise exception '好みが記憶へ1度だけ写っていない %', r; end if;
  perform public.fm_reply_context(morning, false);
  if exists (select from public.fm_memories) then raise exception '取り消しで記憶が残った'; end if;
  perform public.fm_reply_context(morning, true, '{"contextKind":"time","context":{"startMinute":300,"endMinute":600,"weekdays":null,"stance":"suits","load":"any"}}');
  if (select context->>'startMinute' from public.fm_memories) is distinct from '300' then raise exception '直した内容が写っていない'; end if;
  delete from public.fm_memories;
  if (select status from public.fm_context_items where id = morning) <> 'rejected' then raise exception '記憶を消しても受理したままになった'; end if;
  perform public.fm_reply_context(morning, true);

  insert into public.fm_memories(kind, body, context_kind) values ('long', '見出しから先に書く', 'way');
  perform public.fm_reply_context(style, true);
  if (select count(*) from public.fm_memories where context_kind = 'way') <> 1 then raise exception '同じ記憶が二重になった'; end if;
  perform public.fm_reply_context(style, false);
  if (select count(*) from public.fm_memories where context_kind = 'way') <> 1 then raise exception '重複を取り消すと元の記憶まで消えた'; end if;

  r := public.fm_reply_context(dentist, true);
  if r->>'status' is distinct from 'accepted' or r->'structured'->>'start' is null or r->>'expires_at' is null
    or exists (select from public.fm_memories where body = '歯医者') then raise exception '予定の受理が違う %', r; end if;
  begin
    perform public.fm_reply_context(routine, true, '{"weekdays":[8],"startMinute":0,"endMinute":60}');
    raise exception '無い曜日で受理できた';
  exception when check_violation then null; end;

  perform pg_temp.sign_in('context-limit');
  set local role anon;
  perform public.fm_mcp_share_context(md5('context-5'), jsonb_build_array(pg_temp.item('routine', '毎週どこかで部活')));
  set local role authenticated;
  select id into other from public.fm_context_items;
  begin
    perform public.fm_reply_context(other, true);
    raise exception '時刻が無いまま受理できた';
  exception when check_violation then null; end;
  set local role anon;
  r := public.fm_mcp_share_context(md5('context-5'), (select jsonb_agg(pg_temp.item('project', '進行中の件' || chr(64 + i))) from generate_series(1, 20) i));
  if (select count(*) from jsonb_array_elements(r) e where e->>'status' = 'created') <> 19 or r#>>'{19,status}' is distinct from 'limit'
    then raise exception '1日の上限が違う %', r; end if;
  if public.fm_mcp_propose_tasks(md5('context-5'), '[{"title":"資料を配る","origin":{"kind":"mail","label":"連絡"}}]')#>>'{0,status}'
    is distinct from 'created' then raise exception '暮らしの候補がタスクの枠を使った'; end if;
  reset role;
end
$$;

-- 計画に効く未知。答え済みは返さない。
do $$
declare
  r jsonb;
begin
  perform pg_temp.sign_in('context-other');
  insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope)
    values (md5('context-grant-6')::uuid, md5('context-other')::uuid, 'client-6', '読み取りだけ', 'agent.example.invalid', 'schedule');
  insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
    values (md5('context-6'), md5('context-grant-6')::uuid, 'access', now() + interval '1 hour');
  insert into public.fm_tasks(user_id, title, status, due_at, quantity) values
    (md5('context-other')::uuid, '締切のない件', 'open', null, 3),
    (md5('context-other')::uuid, '量のない件', 'open', now() + interval '1 day', null),
    (md5('context-other')::uuid, '通院の準備', 'open', null, null),
    (md5('context-other')::uuid, '候補のままの件', 'inbox', null, null),
    (md5('context-owner')::uuid, '他人の件', 'open', null, null);
  set local role anon;
  r := public.fm_mcp_context_gaps(md5('context-6'));
  if r is distinct from '{"undated":["締切のない件"],"unsized":["量のない件"],
      "known":{"evening":false,"time":false,"place":false,"way":false,"project":false}}'::jsonb
    then raise exception '未知の材料が違う %', r; end if;
  r := public.fm_mcp_context_gaps(md5('context-1'));
  if r->'known' is distinct from '{"evening":false,"time":true,"place":false,"way":true,"project":true}'::jsonb
    then raise exception '答え済みの種類が違う %', r; end if;
  reset role;
end
$$;

-- 下準備は、本人の未完了のタスクと行動にだけ付く。
do $$
declare
  owned uuid := md5('prep-task')::uuid; closed uuid := md5('prep-done')::uuid; others uuid := md5('prep-other')::uuid;
  action uuid := md5('prep-action')::uuid; finished uuid := md5('prep-finished')::uuid;
  links text[] := array['https://lab.example.invalid/a'];
  token text := md5('context-1');
  before jsonb;
  r jsonb;
begin
  insert into public.fm_tasks(id, user_id, title, status) values
    (owned, md5('context-owner')::uuid, '発表の準備', 'open'), (closed, md5('context-owner')::uuid, '終わった件', 'done'),
    (others, md5('context-other')::uuid, '他人の発表', 'open');
  insert into public.fm_task_nodes(id, user_id, task_id, title, is_action, done_at) values
    (action, md5('context-owner')::uuid, owned, '構成を決める', true, null),
    (finished, md5('context-owner')::uuid, owned, '題材を選ぶ', true, now());
  before := (select to_jsonb(n) from public.fm_task_nodes n where id = action);
  set local role anon;
  if public.fm_mcp_attach_preparation(md5('context-3'), owned, null, '要点', links) is distinct from '{"error":"insufficient_scope"}'::jsonb
    then raise exception '以前の接続から下準備を書けた'; end if;
  if public.fm_mcp_attach_preparation(token, closed, null, '要点', links)->>'status' is distinct from 'not_found'
    or public.fm_mcp_attach_preparation(token, others, null, '要点', links)->>'status' is distinct from 'not_found'
    or public.fm_mcp_attach_preparation(token, owned, finished, '要点', links)->>'status' is distinct from 'not_found'
    or public.fm_mcp_attach_preparation(token, others, action, '要点', links)->>'status' is distinct from 'not_found'
    then raise exception '付けられない対象に下準備が付いた'; end if;
  if public.fm_mcp_attach_preparation(token, owned, action, '要点', array['http://lab.example.invalid'])->>'status' is distinct from 'invalid'
    or public.fm_mcp_attach_preparation(token, owned, action, '要点', array_fill(links[1], array[6]))->>'status' is distinct from 'invalid'
    or public.fm_mcp_attach_preparation(token, owned, action, repeat('長', 301), links)->>'status' is distinct from 'invalid'
    then raise exception '形の違う下準備を保存した'; end if;
  perform public.fm_mcp_attach_preparation(token, owned, null, '全体の要点', '{}');
  perform public.fm_mcp_attach_preparation(token, owned, action, '最初の要点', links);
  r := public.fm_mcp_attach_preparation(token, owned, action, '直した要点', '{}');
  if r is distinct from '{"status":"saved"}'::jsonb then raise exception '下準備を保存できない %', r; end if;
  set local role authenticated;
  perform pg_temp.sign_in('context-other');
  if exists (select from public.fm_task_preparations) then raise exception '他人の下準備を読めた'; end if;
  perform pg_temp.sign_in('context-owner');
  if (select array_agg(summary order by summary) from public.fm_task_preparations) is distinct from array['全体の要点','直した要点']
    then raise exception '付け直しで置き換わっていない'; end if;
  reset role;
  if (select to_jsonb(n) from public.fm_task_nodes n where id = action) is distinct from before
    then raise exception '下準備で行動が変わった'; end if;
end
$$;

do $$
declare
  owned uuid := md5('target-task')::uuid;
  goal uuid := md5('target-goal')::uuid;
  action uuid := md5('target-action')::uuid;
  owner_id uuid := md5('context-owner')::uuid;
  token text := md5('context-1');
  r jsonb;
  version_read timestamptz;
begin
  insert into public.fm_tasks(id, user_id, title, status) values (owned, owner_id, '発表の資料', 'open');
  insert into public.fm_task_nodes(id, user_id, task_id, title, is_action, done_criteria)
    values (goal, owner_id, owned, '根拠を集める', false, '出典を示せる');
  insert into public.fm_task_nodes(id, user_id, task_id, parent_id, position, title, is_action) values
    (action, owner_id, owned, goal, 0, '論文を選ぶ', true),
    (md5('target-sibling')::uuid, owner_id, owned, goal, 1, '別の行動', true);
  set local role anon;
  if public.fm_mcp_preparation_target(md5('context-3'), action, null) is distinct from '{"error":"insufficient_scope"}'::jsonb
    then raise exception '予定だけの接続から一歩の依頼を読めた'; end if;
  if public.fm_mcp_preparation_target(md5('context-5'), action, null) is distinct from '[]'::jsonb
    or public.fm_mcp_preparation_target(token, goal, null) is distinct from '[]'::jsonb
    then raise exception '他人の一歩か未完了の行動でないものを返した'; end if;
  r := public.fm_mcp_preparation_target(token, action, null);
  if jsonb_array_length(r) <> 1 or r#>>'{0,id}' is distinct from owned::text
    or jsonb_array_length(r#>'{0,nodes}') <> 2 or r#>>'{0,nodes,0,id}' is distinct from goal::text
    or r#>>'{0,nodes,1,id}' is distinct from action::text or r::text ~ '別の行動|user_id|planned_at|prep_requested'
    then raise exception '選んだ枝の範囲が違う'; end if;
  version_read := (r#>>'{0,updated_at}')::timestamptz;
  if version_read is null or public.fm_mcp_preparation_target(token, action, version_read) <> '[]'::jsonb
    then raise exception '版が合わない'; end if;
  if public.fm_mcp_attach_preparation(token, owned, action, '古い資料', '{}', version_read - interval '1 second')->>'status' is distinct from 'stale'
    or public.fm_mcp_attach_preparation(md5('context-3'), owned, action, '資料', '{}', version_read) is distinct from '{"error":"insufficient_scope"}'::jsonb
    then raise exception '許可か版が違う資料が届いた'; end if;
  if public.fm_mcp_attach_preparation(token, owned, action, '選んだ資料', '{}', version_read)->>'status' is distinct from 'saved'
    then raise exception '選んだ資料を保存できなかった'; end if;
  if public.fm_mcp_preparation_target(token, action, null) <> '[]'::jsonb
    or public.fm_mcp_attach_preparation(token, owned, action, '遅れて届いた資料', '{}', version_read)->>'status' is distinct from 'stale'
    then raise exception '他の接続が資料を上書きした'; end if;
  reset role;
  if (select summary from public.fm_task_preparations where node_id = action) is distinct from '選んだ資料'
    then raise exception '本人が選んだ資料が変わった'; end if;
end
$$;

-- 貼り付けは処理済みの印・Inbox・候補を一緒に確定し、2回目は何も増やさない。
do $$
declare
  capture uuid := md5('context-capture')::uuid;
  tasks jsonb := jsonb_build_array(
    jsonb_build_object('id', md5('paste-1')::uuid, 'title', 'レポートを提出する', 'due_at', null, 'evidence', '来週レポート提出'),
    jsonb_build_object('id', md5('paste-2')::uuid, 'title', '発表の準備', 'due_at', null, 'evidence', '発表の準備'));
  items jsonb := jsonb_build_array(
    pg_temp.item('project', 'ゼミの発表を準備している') || jsonb_build_object('id', md5('paste-3')::uuid),
    pg_temp.item('project', '通院の話') || jsonb_build_object('id', md5('paste-4')::uuid),
    pg_temp.item('project', '資料は別の班が作る') || jsonb_build_object('id', md5('paste-5')::uuid));
begin
  set local role authenticated;
  perform pg_temp.sign_in('context-owner');
  if not public.fm_save_ingestion(capture, 'paste', tasks, items) or public.fm_save_ingestion(capture, 'paste', tasks, items)
    then raise exception '取り込みの処理済みの印が違う'; end if;
  if not exists (select from public.fm_tasks t join public.fm_task_origins o on o.task_id = t.id where t.id = md5('paste-1')::uuid
      and t.status = 'inbox' and t.source = 'import' and t.due_at is null and o.label = '貼り付けた文章' and o.excerpt = '来週レポート提出')
    or exists (select from public.fm_tasks where id = md5('paste-2')::uuid) then raise exception '取り込んだタスクが違う'; end if;
  if not exists (select from public.fm_context_items where id = md5('paste-3')::uuid and status = 'pending' and source = 'paste' and source_label is null)
    or exists (select from public.fm_context_items where id in (md5('paste-4')::uuid, md5('paste-5')::uuid))
    then raise exception '取り込んだ候補が違う'; end if;
  reset role;
end
$$;
do $$
declare
  original uuid; first_id uuid := gen_random_uuid(); second_id uuid := gen_random_uuid(); changed uuid;
  first_row jsonb; relation jsonb; reply jsonb; schedule uuid := gen_random_uuid(); moved uuid := gen_random_uuid();
  original_title text := '図から話を組み立てる';
begin
  set local role authenticated;
  perform pg_temp.sign_in('context-owner');
  insert into public.fm_memories(kind,body,context_kind) values ('long',original_title,'way') returning id into original;
  relation := jsonb_build_object('target','memory','relation','contradicts','id',original,'before',original_title);
  first_row := pg_temp.item('work_style', '目次から組み立てる')
    || jsonb_build_object('id',first_id,'confidence',87,'basis','inferred','replacement',relation,
      'observed_at','2025-11-07T12:00:00+09:00');
  perform pg_temp.sign_in('context-other');
  perform public.fm_save_ingestion(gen_random_uuid(), 'manual', '[]', jsonb_build_array(first_row));
  if exists (select from public.fm_context_items where id = first_id) then raise exception '別の人の記憶を置換対象にできた'; end if;
  perform pg_temp.sign_in('context-owner');
  perform public.fm_save_ingestion(gen_random_uuid(), 'manual', '[]', jsonb_build_array(first_row,
    first_row || jsonb_build_object('id',second_id,'statement','結論から組み立てる')));
  if (select count(*) from public.fm_context_items where id in (first_id,second_id) and status = 'pending') <> 2
    or not exists (select from public.fm_memories where id = original) then raise exception '確認前に置き換えた'; end if;
  perform public.fm_reply_context(first_id,false);
  if not exists (select from public.fm_memories where id = original) then raise exception '却下で元の記憶が消えた'; end if;
  reply := public.fm_reply_context(first_id,true);
  changed := (reply->>'memory_id')::uuid;
  if not exists (select from public.fm_memories where id = changed and source='manual'
      and confidence=87 and basis='inferred' and observed_at = '2025-11-07T03:00:00Z'::timestamptz
      and confirmed_at > observed_at and context_kind='way')
    or exists (select from public.fm_memories where id = original)
    or public.fm_reply_context(first_id,true) is distinct from reply then raise exception '置換と再送'; end if;
  begin
    perform public.fm_reply_context(second_id,true);
    raise exception '置き換え済みの記憶に古い返事で上書きできた';
  exception when sqlstate 'PT409' then null; end;
  reset role;
  if not exists (select from public.fm_memories where id = original and superseded_by = changed and superseded_at is not null)
    then raise exception '置き換えの履歴が無い'; end if;

  set local role authenticated;
  perform public.fm_save_ingestion(gen_random_uuid(), 'call', '[]', jsonb_build_array(
    pg_temp.item('routine','月曜の講義','{"weekdays":[2],"startMinute":540,"endMinute":630}') || jsonb_build_object('id',schedule)));
  perform public.fm_reply_context(schedule,true);
  perform public.fm_save_ingestion(gen_random_uuid(), 'answer', '[]', jsonb_build_array(
    pg_temp.item('routine','月曜の講義','{"weekdays":[2],"startMinute":600,"endMinute":690}')
      || jsonb_build_object('id',moved,'replacement',jsonb_build_object('target','context','id',schedule,
        'before','月曜の講義','relation','refines'))));
  reply := public.fm_reply_context(moved,true);
  if reply#>>'{structured,startMinute}' is distinct from '600' or reply#>>'{replacement,id}' is distinct from schedule::text
    or exists (select from public.fm_memories where body = '月曜の講義')
    or exists (select from public.fm_context_items where id = schedule) then raise exception '端末用の枠を更新できない'; end if;
  reset role;
end $$;
do $$
declare
  u uuid := md5('context-owner')::uuid;
  checked jsonb;
begin
  insert into public.fm_memories(user_id,kind,body) values (md5('context-other')::uuid,'long','別の人の仕事');
  insert into public.fm_memories(user_id,kind,body,confirmed_at) values (u,'long','まだ確認していない',null);
  if public.fm_mcp_intake_memories(md5('context-1')) is not null then raise exception '同意のない記憶の照合'; end if;
  insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at) values (u,'ai-v2',now())
    on conflict(user_id) do update set ai_consent_version = 'ai-v2', ai_consent_at = now();
  set local role service_role;
  if public.fm_mcp_intake_memories(md5('context-3')) is not null then raise exception '範囲外の照合'; end if;
  checked := public.fm_mcp_intake_memories(md5('context-1'));
  if checked is null or checked::text ~ '別の人の仕事|まだ確認していない|"user_id"' or not (checked->'memories' @> '[{"body":"目次から組み立てる"}]')
    or not (checked->'schedules' @> '[{"statement":"月曜の講義","structured":{"startMinute":600}}]')
    or checked->'schedules' @> '[{"statement":"月曜の講義","structured":{"startMinute":540}}]'
    then raise exception '本人の確認済みの記憶と有効な生活枠だけを照合できない'; end if;
  reset role;
end $$;
do $$
declare
  u uuid := md5('context-other')::uuid;
  unconfirmed uuid := gen_random_uuid(); short_id uuid := gen_random_uuid();
  expired uuid := gen_random_uuid(); available uuid := gen_random_uuid();
  original uuid := gen_random_uuid(); change_id uuid := gen_random_uuid(); changed uuid; existing uuid := gen_random_uuid();
  past jsonb := '{"start":"2025-01-01T09:00:00Z","end":null}';
  problems text[] := '{}';
begin
  perform pg_temp.sign_in('context-other');
  set local role authenticated;
  insert into public.fm_memories(id,kind,body,confirmed_at,expires_at) values
    (unconfirmed,'long','未確認の予定',null,null), (short_id,'short','まだ確認していない予定',null,now()+interval '1 day');
  if exists (select from public.fm_memories where id in (unconfirmed,short_id)) then
    problems := array_append(problems,'未確認の記憶を読めた');
  end if;
  perform public.fm_use_memories(array[unconfirmed,short_id]);
  reset role;
  if exists (select from public.fm_memories where id in (unconfirmed,short_id) and last_used_at is not null) then
    problems := array_append(problems,'未確認の記憶に利用日が付いた');
  end if;

  insert into public.fm_context_items(id,user_id,kind,statement,basis,source,structured,expires_at) values
    (gen_random_uuid(),u,'routine','以前の夜の会議','user_said','manual','{"weekdays":[2],"startMinute":1080,"endMinute":1200}',now()),
    (expired,u,'commitment','以前の約束','user_said','manual',past,now()-interval '1 day'),
    (available,u,'commitment','今度の約束','user_said','manual',null,null);
  set local role anon;
  if public.fm_mcp_context_gaps(md5('context-6'))#>>'{known,evening}' is distinct from 'false' then
    problems := array_append(problems,'期限切れの候補を既知とした');
  end if;
  set local role authenticated;
  if public.fm_reply_context(expired,true) is not null then
    problems := array_append(problems,'期限切れを承認した');
  end if;
  if public.fm_reply_context(available,true,past) is not null then
    problems := array_append(problems,'修正で期限切れの予定を承認した');
  end if;
  if public.fm_reply_context(expired,false)->>'status' is distinct from 'rejected' then
    raise exception '期限切れの候補を却下できなかった';
  end if;

  insert into public.fm_memories(id,kind,body,context_kind) values (original,'long','見出しを先に作る','way');
  perform public.fm_save_ingestion(gen_random_uuid(),'manual','[]',jsonb_build_array(
    pg_temp.item('work_style','本文を先に作る') || jsonb_build_object('id',change_id,'replacement',
      jsonb_build_object('target','memory','id',original,'before','見出しを先に作る','relation','contradicts'))));
  changed := (public.fm_reply_context(change_id,true)->>'memory_id')::uuid;
  if changed is null or exists (select from public.fm_memories where id = original) then raise exception '置き換えに失敗'; end if;
  perform public.fm_reply_context(change_id,false);
  perform public.fm_reply_context(change_id,false);
  if not exists (select from public.fm_memories where id = original and superseded_at is null and superseded_by is null)
    or exists (select from public.fm_memories where id = changed) then
    problems := array_append(problems,'取り消しで元の記憶に戻らない');
  else
    insert into public.fm_memories(id,kind,body,context_kind) values (existing,'long','本文を先に作る','way');
    perform public.fm_reply_context(change_id,true);
    if exists (select from public.fm_memories where id = original) then raise exception '既存の記憶に置き換えなかった'; end if;
    perform public.fm_reply_context(change_id,false);
    if (select count(*) from public.fm_memories where id in (original,existing)) <> 2 then
      problems := array_append(problems,'取り消しで既存の記憶を失った');
    end if;
  end if;
  reset role;
  if cardinality(problems) > 0 then raise exception '記憶と候補の検査 %',problems; end if;
end $$;
commit;

-- 退会は別の取引で行われる。写した記憶が残っていても、候補・下準備・参照ごと消える。
delete from auth.users where id in (md5('context-owner')::uuid, md5('context-other')::uuid, md5('context-limit')::uuid);
do $$ begin
  if exists (select from public.fm_context_items) or exists (select from public.fm_task_preparations)
    or exists (select from fm_private.mcp_context_refs) then raise exception '退会しても受け取った内容が残った'; end if;
end $$;
