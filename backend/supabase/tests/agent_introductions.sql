begin;
insert into auth.users values (md5('intro-owner')::uuid), (md5('intro-other')::uuid), (md5('intro-race')::uuid);
insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at)
values (md5('intro-other')::uuid, 'ai-v2', now()), (md5('intro-race')::uuid, 'ai-v2', now());
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope)
select md5(k)::uuid, md5(u)::uuid, 'client', '接続先', 'example.invalid', s from (values
  ('intro-a', 'intro-owner', 'schedule context'), ('intro-b', 'intro-owner', 'schedule context'),
  ('intro-left', 'intro-race', 'schedule context'), ('intro-right', 'intro-race', 'schedule context'),
  ('intro-read', 'intro-owner', 'schedule'), ('intro-c', 'intro-other', 'schedule context')
) g(k,u,s);
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
select md5(k), md5(k)::uuid, 'access', now() + interval '1 hour'
  from unnest(array['intro-a','intro-b','intro-read','intro-c','intro-left','intro-right']) k;
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at) values
  (md5('intro-rotated'), md5('intro-a')::uuid, 'access', now() + interval '1 hour'),
  (md5('intro-expired'), md5('intro-a')::uuid, 'access', now() - interval '1 second'),
  (md5('intro-refresh'), md5('intro-a')::uuid, 'refresh', now() + interval '1 day');

do $$
declare
  owner_id uuid := md5('intro-owner')::uuid; token text := md5('intro-a');
  session_id uuid; created uuid; started timestamptz;
  opened jsonb; r jsonb; bad jsonb;
  payload jsonb := '[{"topic":"report","basis":"user_said","due_on":"2028-02-29"},
    {"topic":"morning","basis":"inferred"},{"topic":"research","basis":"user_said"}]';
  inactive jsonb := '{"error":"inactive"}'; invalid jsonb := '{"error":"invalid"}';
  conflict jsonb := '{"error":"conflict"}'; narrow jsonb := '{"error":"insufficient_scope"}';
begin
  if exists (select from pg_proc p where p.pronamespace in ('public'::regnamespace,'fm_private'::regnamespace)
      and p.proname like '%introduction%' and p.proname not in ('fm_mcp_get_introduction','fm_mcp_share_introduction')
      and has_function_privilege('anon',p.oid,'execute'))
    or has_schema_privilege('authenticated','fm_private','usage') or has_schema_privilege('anon','fm_private','usage')
    then raise exception '本人用の操作か候補の直接参照が公開されている'; end if;
  set local role anon;
  if public.fm_mcp_get_introduction(token) is distinct from inactive
    or public.fm_mcp_get_introduction(md5('intro-read')) is distinct from narrow
    then raise exception '本人の開始前に対話が見えるか範囲の検査がない'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  if public.fm_begin_introduction(token::uuid) is distinct from inactive then raise exception 'AI 同意なしで開始できた'; end if;
  insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at) values (owner_id, 'ai-v2', now());
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  if public.fm_begin_introduction(token::uuid) is distinct from inactive then raise exception '匿名で開始できた'; end if;
  perform set_config('request.jwt.claims','{}',true);
  perform set_config('request.method','GET',true);
  if public.fm_begin_introduction(token::uuid) is distinct from inactive then raise exception 'GET で開始できた'; end if;
  perform set_config('request.method','POST',true);
  if public.fm_begin_introduction(md5('intro-c')::uuid) is distinct from inactive
    or public.fm_begin_introduction(md5('intro-read')::uuid) is distinct from narrow
    or public.fm_begin_introduction(null) is distinct from inactive
    then raise exception '別の接続の許可で開始できた'; end if;

  started := clock_timestamp();
  r := public.fm_begin_introduction(token::uuid);
  session_id := (r->>'id')::uuid;
  if session_id is null or r - 'expires_at' is distinct from jsonb_build_object('id',session_id,'phase','waiting','items','[]'::jsonb)
    or ((r->>'expires_at')::timestamptz - interval '15 minutes' between started and clock_timestamp()) is not true
    or public.fm_begin_introduction(token::uuid) is distinct from r
    or public.fm_read_introduction(session_id) is distinct from r then raise exception '開始・再開・15分の期限が一致しない'; end if;
  opened := r - array['phase','items'];
  perform set_config('request.jwt.claim.sub','',true);
  set local role anon;
  if public.fm_mcp_share_introduction(token,session_id,payload) is distinct from inactive
    or exists (select from unnest(array['intro-expired','intro-refresh','intro-b','intro-c',null]) k
      where public.fm_mcp_get_introduction(md5(k)) is distinct from inactive)
    then raise exception '開封前に届いたか他の接続や無効な鍵が使えた'; end if;
  if public.fm_mcp_get_introduction(token) is distinct from opened
    or public.fm_mcp_get_introduction(md5('intro-rotated')) is distinct from opened
    or public.fm_mcp_share_introduction(md5('intro-b'),session_id,payload) is distinct from inactive
    or public.fm_mcp_share_introduction(md5('intro-c'),session_id,payload) is distinct from inactive
    or public.fm_mcp_share_introduction(md5('intro-read'),session_id,payload) is distinct from narrow
    or public.fm_mcp_share_introduction(token,gen_random_uuid(),payload) is distinct from inactive
    then raise exception '開封情報の範囲か送信元の接続が違う'; end if;
  for bad in select value from jsonb_array_elements('[
    null,{},[],[null],["report"],[{}],[{"topic":"report"}],[{"basis":"inferred"}],
    [{"topic":"report","basis":null}],[{"topic":"report","basis":"unknown"}],
    [{"topic":"自由入力","basis":"inferred"}],[{"topic":"report","basis":"inferred","text":"入力"}],
    [{"topic":"report","basis":"inferred","due_on":"2028-02-29"}],
    [{"topic":"student","basis":"user_said","due_on":"2028-02-29"}],
    [{"topic":"student","basis":"inferred"},{"topic":"student","basis":"user_said"}],
    [{"topic":"morning","basis":"inferred"},{"topic":"evening","basis":"user_said"}],
    [{"topic":"report","basis":"inferred"},{"topic":"student","basis":"inferred","email":"field"}],
    [{"topic":"report","basis":"inferred"},{"topic":"student","basis":"inferred"},
     {"topic":"seminar","basis":"inferred"},{"topic":"creator","basis":"inferred"}]
  ]') union all select null::jsonb
    union all select jsonb_build_array(jsonb_build_object('topic','report','basis','user_said','due_on',d))
      from unnest(array[null,'2027-02-29','2027-2-02','2027-01-01T12:00Z','0000-01-01','2028-01-32']) d loop
    if public.fm_mcp_share_introduction(token,session_id,bad) is distinct from invalid
      then raise exception '不正な候補を受け付けた'; end if;
  end loop;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  if public.fm_read_introduction(session_id) is distinct from opened || '{"phase":"opened","items":[]}'::jsonb
    then raise exception '不正な候補が一部残った'; end if;
  started := clock_timestamp();
  if public.fm_mcp_share_introduction(token,session_id,payload) is distinct from '{"received":3}'::jsonb
    or public.fm_mcp_share_introduction(md5('intro-rotated'),session_id,payload) is distinct from '{"received":3}'::jsonb
    or public.fm_mcp_share_introduction(token,session_id,payload - 1) is distinct from conflict
    or public.fm_mcp_get_introduction(token) is distinct from inactive
    then raise exception '受信件数、再送、上書き、受信後の公開範囲が違う'; end if;
  r := public.fm_read_introduction(session_id);
  if r#>>'{items,1,intake,kind}' is distinct from 'preference' or r#>>'{items,1,intake,structured,contextKind}' is distinct from 'time'
    or r#>>'{items,2,intake,kind}' is distinct from 'project' or r#>>'{items,2,intake,observed_at}' is null
    or r - 'expires_at' #- '{items,1,intake}' #- '{items,2,intake}' is distinct from jsonb_build_object('id', session_id, 'phase','ready','items','[
    {"topic":"report","kind":"task","text":"レポートを書く","basis":"user_said","due_on":"2028-02-29","answer":"pending"},
    {"topic":"morning","kind":"memory","text":"朝の6時から12時に集中しやすい","basis":"inferred","due_on":null,"answer":"pending"},
    {"topic":"research","kind":"memory","text":"研究に取り組んでいる","basis":"user_said","due_on":null,"answer":"pending"}
  ]'::jsonb) or ((r->>'expires_at')::timestamptz - interval '24 hours' between started and clock_timestamp()) is not true
    or public.fm_begin_introduction(token::uuid) is distinct from r
    then raise exception '本人向け候補と24時間の期限が違う'; end if;
  perform set_config('request.jwt.claim.sub',md5('intro-other')::uuid::text,true);
  if public.fm_read_introduction(session_id) is distinct from inactive
    or public.fm_close_introduction(session_id) is distinct from inactive
    or public.fm_decide_introduction(session_id,'report',true) is distinct from inactive
    then raise exception '別人が対話を取得・終了・承認できた'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  if public.fm_decide_introduction(session_id,'student',true) is distinct from invalid
    or public.fm_decide_introduction(session_id,'report',null) is distinct from invalid
    then raise exception '未提示の候補か空の回答が通った'; end if;
  r := public.fm_decide_introduction(session_id,'research',false);
  if r#>>'{items,2,answer}' is distinct from 'declined' or r->>'phase' is distinct from 'ready'
    or public.fm_decide_introduction(session_id,'research',false) is distinct from r
    or public.fm_decide_introduction(session_id,'research',true) is distinct from conflict
    then raise exception '拒否した候補が再利用された'; end if;
  reset role;
  if exists (select from public.fm_tasks where user_id = owner_id)
    or exists (select from public.fm_memories where user_id = owner_id)
    or exists (select from public.fm_context_items where user_id = owner_id)
    or exists (select from fm_private.embedding_jobs where user_id = owner_id)
    or exists (select from public.fm_group_tasks where created_by = owner_id)
    or exists (select from public.fm_group_task_links where user_id = owner_id)
    then raise exception '候補の受信か拒否で個人・チーム・索引に書き込んだ'; end if;
  set local role authenticated;
  set local timezone = 'America/Los_Angeles';
  r := public.fm_decide_introduction(session_id,'report',true);
  created := (r->>'created_task')::uuid;
  if created is null or r#>>'{items,0,answer}' is distinct from 'accepted'
    or public.fm_decide_introduction(session_id,'report',true) is distinct from r - 'created_task'
    or public.fm_decide_introduction(session_id,'report',false) is distinct from conflict
    or not exists (select from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id
      where t.id = created and t.user_id = owner_id and t.title = 'レポートを書く' and t.source = 'mcp'
        and t.status = 'open' and t.kind is null and t.due_at = '2028-02-29 23:59:00+09'::timestamptz
        and t.planned_at is null and n.is_action and n.done_at is null)
    then raise exception '承認・再送時の作成結果か東京の締切が違う'; end if;
  r := public.fm_decide_introduction(session_id,'morning',true,'{"confidence":86,"kind":"preference"}');
  if r->>'phase' is distinct from 'done' or r#>>'{items,1,answer}' is distinct from 'accepted' or r ? 'created_task'
    or public.fm_read_introduction(session_id) is distinct from r
    or public.fm_mcp_get_introduction(token) is distinct from inactive
    or public.fm_mcp_share_introduction(token,session_id,payload) is distinct from '{"received":3}'::jsonb
    or not exists (select from public.fm_context_items c join public.fm_memories m on c.memory_id = m.id
      where c.user_id = owner_id and c.status = 'accepted' and c.kind = 'preference' and c.basis = 'inferred' and c.source = 'introduction' and m.source = 'introduction'
        and m.kind = 'long' and m.basis = 'inferred' and m.confidence = 86 and m.context_kind = 'time' and m.body = '朝の6時から12時に集中しやすい'
        and m.context = '{"startMinute":360,"endMinute":720,"weekdays":null,"stance":"suits","load":"heavy"}')
    then raise exception '時間帯の承認か承認後の公開範囲が違う'; end if;
end $$;
reset role;

do $$
declare
  token text := md5('intro-a'); old_id uuid; session_id uuid; rejected uuid; inbox uuid;
  payload jsonb; r jsonb;
begin
  select id into strict old_id from fm_private.agent_introductions where grant_id = token::uuid;
  set local role authenticated;
  insert into public.fm_tasks(title,status,source) values ('ゼミの発表 資料を作る。','inbox','manual') returning id into inbox;
  perform public.fm_mcp_share_context(token,'[{"kind":"project","statement":"学業に取り組んでいる","basis":"inferred"}]');
  select id into strict rejected from public.fm_context_items where statement = '学業に取り組んでいる';
  perform public.fm_reply_context(rejected,false);
  for payload in select value from jsonb_array_elements('[
    [{"topic":"report","basis":"user_said","due_on":"2031-01-01"},{"topic":"seminar","basis":"inferred"},
     {"topic":"student","basis":"user_said"}],
    [{"topic":"morning","basis":"user_said"}]
  ]') loop
    r := public.fm_begin_introduction(token::uuid);
    session_id := (r->>'id')::uuid;
    if session_id is null or session_id = old_id or r->>'phase' is distinct from 'waiting'
      or public.fm_read_introduction(old_id) is distinct from '{"error":"inactive"}'::jsonb
      or public.fm_mcp_get_introduction(token)->>'id' is distinct from session_id::text
      or public.fm_mcp_share_introduction(token,session_id,payload) is distinct from jsonb_build_object('received',jsonb_array_length(payload))
      then raise exception '回答後に同じ接続で新しく開けない'; end if;
    for n in 0..jsonb_array_length(payload)-1 loop
      r := public.fm_decide_introduction(session_id,payload->n->>'topic',true);
      if r->'items'->n->>'answer' is distinct from 'exists' or r ? 'created_task'
        or public.fm_decide_introduction(session_id,payload->n->>'topic',true) is distinct from r
        then raise exception '登録済みか拒否済みの項目を作り直した'; end if;
    end loop;
    old_id := session_id;
  end loop;
  if (select count(*) from public.fm_tasks) <> 2 or (select count(*) from public.fm_memories) <> 1
    or (select count(*) from public.fm_context_items) <> 2
    or not exists (select from public.fm_context_items where id = rejected and status = 'rejected' and memory_id is null)
    or not exists (select from public.fm_tasks where id = inbox and status = 'inbox' and source = 'manual' and due_at is null)
    or not exists (select from public.fm_tasks where title = 'レポートを書く' and due_at = '2028-02-29 23:59+09'::timestamptz)
    then raise exception '既存のタスク、記憶か拒否が変更された'; end if;
end $$;

do $$
declare
  token text := md5('intro-c'); session_id uuid; topic_row record; r jsonb;
begin
  perform set_config('request.jwt.claim.sub',md5('intro-other')::uuid::text,true);
  for topic_row in select * from (values
    ('coursework','授業課題に回答する','coursework',null), ('report','レポートを書く',null,null),
    ('seminar','ゼミの発表資料を作る',null,null),
    ('video_edit','YouTube動画を編集する','youtube',null), ('captions','YouTube動画の字幕だけ直す','youtube',null),
    ('social_draft','SNS投稿の下書きだけ作る','social_post',null),
    ('student','学業に取り組んでいる','project','fact'), ('research','研究に取り組んでいる','project','fact'),
    ('creator','動画制作やSNS運用に携わっている','project','fact'),
    ('outline_first','見出しを決めてから本文を書く','work_style','way'),
    ('supplied_media','支給素材の編集だけを担当する','work_style','way'),
    ('small_steps','作業を小さく分けて進めたい','work_style','way'),
    ('evening','夜の18時から22時に集中しやすい','preference','time')
  ) spec(topic,label,kind,memory_kind) loop
    session_id := (public.fm_begin_introduction(token::uuid)->>'id')::uuid;
    perform public.fm_mcp_get_introduction(token);
    perform public.fm_mcp_share_introduction(token,session_id,jsonb_build_array(
      jsonb_build_object('topic',topic_row.topic,'basis','inferred')));
    r := public.fm_decide_introduction(session_id,topic_row.topic,true);
    if r->>'phase' is distinct from 'done' or r#>>'{items,0,text}' is distinct from topic_row.label
      or r#>>'{items,0,answer}' is distinct from 'accepted' then raise exception '分類か表示が違う %',topic_row.topic; end if;
    if topic_row.memory_kind is null then
      if not exists (select from public.fm_tasks where id = (r->>'created_task')::uuid and title = topic_row.label
        and kind is not distinct from topic_row.kind and status = 'open' and source = 'mcp' and due_at is null and planned_at is null)
        then raise exception '期限なしのタスクを正しく登録できない %',topic_row.topic; end if;
    elsif r ? 'created_task' or not exists (select from public.fm_context_items c join public.fm_memories m on m.id = c.memory_id
      where c.kind = topic_row.kind and c.status = 'accepted' and c.source = 'introduction' and m.source = 'introduction' and m.body = topic_row.label
        and m.kind = 'long' and m.context_kind = topic_row.memory_kind and m.context is not distinct from
          case when topic_row.memory_kind = 'time' then
            '{"startMinute":1080,"endMinute":1320,"weekdays":null,"stance":"suits","load":"heavy"}'::jsonb end)
      then raise exception '承認済みの記憶を正しく登録できない %',topic_row.topic; end if;
  end loop;
  reset role;
  if (select count(*) from fm_private.embedding_jobs where user_id = md5('intro-other')::uuid) <> 12
    or exists (select from fm_private.embedding_jobs j join public.fm_memories m on m.id = j.item_id
      where j.user_id = md5('intro-other')::uuid and j.kind = 'memory' and m.context_kind = 'time')
    or exists (select from public.fm_group_tasks where created_by = md5('intro-other')::uuid)
    or exists (select from public.fm_group_task_links where user_id = md5('intro-other')::uuid)
    then raise exception '本人の承認後の索引か共有の範囲が違う'; end if;
end $$;

do $$
declare
  token text := md5('intro-c');
  session_id uuid;
  prior uuid;
  pending uuid;
  before_text text := '午前は重い作業を避ける';
  review jsonb;
  r jsonb;
begin
  perform set_config('request.jwt.claim.sub',md5('intro-other')::uuid::text,true);
  set local role authenticated;
  insert into public.fm_memories(kind,body,context_kind,context)
    values ('long',before_text,'time','{"startMinute":480,"endMinute":600,"weekdays":null,"stance":"avoid","load":"heavy"}')
    returning id into prior;
  session_id := (public.fm_begin_introduction(token::uuid)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(token);
  perform public.fm_mcp_share_introduction(token,session_id,'[{"topic":"morning","basis":"user_said"}]');
  review := jsonb_build_object('kind','preference','confidence',92,'replacement',jsonb_build_object(
    'id',prior,'before',before_text,'relation','contradicts','target','memory'));
  if public.fm_decide_introduction(session_id,'morning',true,review || '{"statement":"未提示の話"}') is distinct from '{"error":"invalid"}'::jsonb
    then raise exception '初回の候補を自由文に差し替えられた'; end if;
  r := public.fm_decide_introduction(session_id,'morning',true,review);
  pending := r#>>'{items,0,pending_context_id}';
  if pending is null or r#>>'{items,0,kind}' is distinct from 'memory'
    or r#>>'{items,0,replacement,id}' is distinct from prior::text
    or public.fm_decide_introduction(session_id,'morning',true,review) is distinct from r
    or not exists (select from public.fm_context_items where id = pending and status = 'pending' and memory_id is null)
    or not exists (select from public.fm_memories where id = prior)
    then raise exception '初回候補への同意だけで以前の好みが変わった'; end if;
  perform public.fm_reply_context(pending,true);
  if exists (select from public.fm_memories where id = prior) or not exists (
    select from public.fm_memories where source = 'introduction' and basis = 'said' and confidence = 92 and context_kind = 'time')
    then raise exception '初回の好みを確認後に置き換えられなかった'; end if;
  reset role;
end $$;

do $$
declare
  token text := md5('intro-b'); owner_id uuid := md5('intro-owner')::uuid; session_id uuid;
  payload jsonb := '[{"topic":"captions","basis":"user_said"},{"topic":"evening","basis":"inferred"}]';
  inactive jsonb := '{"error":"inactive"}'; test_case text;
begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  foreach test_case in array array['send','review','close','consent','scope','revoke'] loop
    set local role authenticated;
    session_id := (public.fm_begin_introduction(token::uuid)->>'id')::uuid;
    if public.fm_mcp_get_introduction(token)->>'id' is distinct from session_id::text or session_id is null
      then raise exception '新しい対話が開けなかった'; end if;
    if test_case <> 'send' and public.fm_mcp_share_introduction(token,session_id,payload) is distinct from '{"received":2}'::jsonb
      then raise exception '候補が届かなかった'; end if;
    case test_case
      when 'send', 'review' then
        reset role;
        update fm_private.agent_introductions set send_until = clock_timestamp() where id = session_id;
        set local role authenticated;
        if test_case = 'review' then
          if public.fm_mcp_share_introduction(token,session_id,payload) is distinct from inactive
            or public.fm_decide_introduction(session_id,'evening',false)#>>'{items,1,answer}' is distinct from 'declined'
            then raise exception '送信期限と確認期限が混同された'; end if;
          reset role;
          update fm_private.agent_introductions set review_until = clock_timestamp() where id = session_id;
        end if;
      when 'close' then
        if public.fm_close_introduction(session_id) is distinct from '{"closed":true}'::jsonb
          or public.fm_close_introduction(session_id) is distinct from '{"closed":true}'::jsonb
          then raise exception '終了の再送に失敗した'; end if;
      when 'consent' then
        update public.fm_profiles set ai_consent_version = null, ai_consent_at = null where user_id = owner_id;
        if public.fm_begin_introduction(token::uuid) is distinct from inactive
          or public.fm_decide_introduction(session_id,'captions',true) is distinct from inactive
          then raise exception '同意の撤回後も使えた'; end if;
        update public.fm_profiles set ai_consent_version = 'ai-v2', ai_consent_at = now() where user_id = owner_id;
      when 'scope' then
        reset role;
        update public.fm_mcp_grants set scope = 'schedule' where id = token::uuid;
        update public.fm_mcp_grants set scope = 'schedule context' where id = token::uuid;
      when 'revoke' then
        update public.fm_mcp_grants set revoked_at = now() where id = token::uuid;
        if public.fm_begin_introduction(token::uuid) is distinct from inactive
          then raise exception '解除済みの接続から再開できた'; end if;
    end case;
    set local role authenticated;
    if public.fm_decide_introduction(session_id,'captions',true) is distinct from inactive
      or public.fm_read_introduction(session_id) is distinct from inactive
      or public.fm_mcp_get_introduction(token) is distinct from inactive
      or public.fm_mcp_share_introduction(token,session_id,payload) is distinct from inactive
      or exists (select from public.fm_tasks where title = 'YouTube動画の字幕だけ直す')
      then raise exception '期限・終了・撤回後に開封、送信または回答できた %',test_case; end if;
    reset role;
    if exists (select from fm_private.introduction_items where introduction_id = session_id)
      then raise exception '終了した対話に候補が残る %',test_case; end if;
  end loop;
end $$;
commit;

begin;
create extension if not exists dblink;
create function pg_temp.intro_race(first_sql text, second_sql text default null, out a jsonb, out b jsonb)
language plpgsql as $$
declare
  first_pid int; second_pid int; deadline timestamptz;
begin
  select pid into strict first_pid from dblink('first','select pg_backend_pid()') as s(pid int);
  select pid into strict second_pid from dblink('second','select pg_backend_pid()') as s(pid int);
  perform dblink_exec('first','begin');
  select result into strict a from dblink('first',first_sql) as s(result jsonb);
  perform dblink_send_query('second',coalesce(second_sql,first_sql));
  deadline := clock_timestamp() + interval '8 seconds';
  while not first_pid = any(pg_blocking_pids(second_pid)) loop
    if clock_timestamp() > deadline then raise exception '先の操作の確定を待たなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('first','commit');
  select result into strict b from dblink_get_result('second') as s(result jsonb);
  perform from dblink_get_result('second') as s(result jsonb);
end $$;

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L',current_setting('unix_socket_directories'),
    current_setting('port'),current_database(),session_user);
  u uuid := md5('intro-race')::uuid;
  tokens text[] := array[md5('intro-left'),md5('intro-right')];
  ids uuid[]; race record; result jsonb;
  payload jsonb := '[{"topic":"coursework","basis":"user_said"},{"topic":"student","basis":"inferred"}]';
  shared jsonb := '[{"topic":"captions","basis":"user_said"},{"topic":"small_steps","basis":"inferred"}]';
begin
  perform dblink_connect('first',conn);
  perform dblink_connect('second',conn);
  perform dblink_exec('first',format('set role authenticated; set request.jwt.claim.sub = %L; set statement_timeout = ''15s''',u));
  perform dblink_exec('second',format('set role authenticated; set request.jwt.claim.sub = %L; set statement_timeout = ''15s''',u));
  select * into race from pg_temp.intro_race(format('select fm_begin_introduction(%L)',tokens[1]));
  ids[1] := (race.a->>'id')::uuid;
  if ids[1] is null or race.a is distinct from race.b then raise exception '同じ接続に2つの対話を作成した'; end if;
  perform from dblink('first',format('select fm_mcp_get_introduction(%L)',tokens[1])) as s(r jsonb);
  perform dblink_exec('second','set role anon');
  select * into race from pg_temp.intro_race(
    format('select fm_mcp_share_introduction(%L,%L,%L)',tokens[1],ids[1],payload),
    format('select fm_mcp_share_introduction(%L,%L,%L)',tokens[1],ids[1],shared));
  if race.a is distinct from '{"received":2}'::jsonb or race.b is distinct from '{"error":"conflict"}'::jsonb
    then raise exception '同時に届いた別の内容で上書きされた'; end if;
  perform dblink_exec('second','set role authenticated');
  select * into race from pg_temp.intro_race(format('select fm_decide_introduction(%L,''coursework'',true)',ids[1]));
  if race.a->>'created_task' is null or race.a - 'created_task' is distinct from race.b
    or (select count(*) from public.fm_tasks where user_id = u) <> 1 then raise exception '同時承認で二重作成した'; end if;
  select * into race from pg_temp.intro_race(
    format('select fm_decide_introduction(%L,''student'',false)',ids[1]),
    format('select fm_decide_introduction(%L,''student'',true)',ids[1]));
  if race.a#>>'{items,1,answer}' is distinct from 'declined' or race.b is distinct from '{"error":"conflict"}'::jsonb
    or exists (select from public.fm_memories where user_id = u) then raise exception '先の拒否が後の承認で覆った'; end if;

  for n in 1..2 loop
    select r into strict result from dblink('first',format('select fm_begin_introduction(%L)',tokens[n])) as s(r jsonb);
    ids[n] := (result->>'id')::uuid;
    perform from dblink('first',format('select fm_mcp_get_introduction(%L)',tokens[n])) as s(r jsonb);
    select r into strict result from dblink('first',format('select fm_mcp_share_introduction(%L,%L,%L)',tokens[n],ids[n],shared)) as s(r jsonb);
    if result is distinct from '{"received":2}'::jsonb then raise exception '別の接続に同じ候補を送れなかった'; end if;
  end loop;
  for n in 0..1 loop
    select * into race from pg_temp.intro_race(
      format('select fm_decide_introduction(%L,%L,true)',ids[1],shared->n->>'topic'),
      format('select fm_decide_introduction(%L,%L,true)',ids[2],shared->n->>'topic'));
    if race.a->'items'->n->>'answer' is distinct from 'accepted' or race.b->'items'->n->>'answer' is distinct from 'exists'
      or race.b ? 'created_task' then raise exception '別の接続から同じ候補を二重登録した'; end if;
  end loop;
  if (select count(*) from public.fm_tasks where user_id = u) <> 2 or (select count(*) from public.fm_memories where user_id = u) <> 1
    then raise exception '同時承認による登録件数が違う'; end if;

  for n in 1..2 loop
    select r into strict result from dblink('first',format('select fm_begin_introduction(%L)',tokens[n])) as s(r jsonb);
    ids[n] := (result->>'id')::uuid;
    perform from dblink('first',format('select fm_mcp_get_introduction(%L)',tokens[n])) as s(r jsonb);
    if n = 1 then
      perform dblink_exec('second','set role anon');
      select * into race from pg_temp.intro_race(
        format('update fm_mcp_grants set revoked_at = now() where id = %L returning ''{}''::jsonb',tokens[1]),
        format('select fm_mcp_share_introduction(%L,%L,%L)',tokens[1],ids[1],payload));
    else
      perform dblink_exec('second','set role authenticated');
      perform from dblink('first',format('select fm_mcp_share_introduction(%L,%L,%L)',tokens[2],ids[2],payload)) as s(r jsonb);
      select * into race from pg_temp.intro_race(
        'update fm_profiles set ai_consent_version = null, ai_consent_at = null returning ''{}''::jsonb',
        format('select fm_decide_introduction(%L,''student'',true)',ids[2]));
    end if;
    if race.b is distinct from '{"error":"inactive"}'::jsonb or exists (select from fm_private.introduction_items where introduction_id = ids[n])
      or exists (select from public.fm_memories where user_id = u and body = '学業に取り組んでいる')
      then raise exception '接続解除か同意撤回に遅れた操作が反映された'; end if;
  end loop;
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
end $$;
rollback;
delete from auth.users where id in (md5('intro-owner')::uuid, md5('intro-other')::uuid, md5('intro-race')::uuid);
do $$ begin
  if exists (select from fm_private.agent_introductions) or exists (select from fm_private.introduction_items)
    or exists (select from public.fm_context_items where user_id in (md5('intro-owner')::uuid,md5('intro-other')::uuid))
    then raise exception '退会後も対話が残る'; end if;
end $$;
select 'agent introductions ok' as result;

\ir introduction_candidates.sql
