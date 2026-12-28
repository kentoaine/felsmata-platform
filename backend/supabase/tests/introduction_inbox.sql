\set ON_ERROR_STOP on
begin;

insert into auth.users values (md5('intake')::uuid),(md5('intake-other')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('intake')::uuid,'ai-v2',now()),(md5('intake-other')::uuid,null,null);
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  select md5(k)::uuid,md5('intake')::uuid,k,'架空の接続','example.invalid','schedule context'
  from unnest(array['intake-one','intake-two','intake-three']) k;
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5(k),md5(k)::uuid,'access',now()+interval '1 hour'
  from unnest(array['intake-one','intake-two','intake-three']) k;

set local request.method = 'POST';
select set_config('request.jwt.claim.sub',md5('intake')::uuid::text,true);

do $$
declare
  k text;
  keys text[] := array['role','projects','people','tasks','routine','rhythm','blockers','tools'];
  dropped jsonb := '{"invalid":0,"duplicate":0}';
  sid uuid;
  first_id uuid;
  candidate_id uuid;
  item_id uuid;
  info jsonb;
  result jsonb;
  session jsonb;
  items jsonb;
  prompts jsonb := '[]';
  digest text;
  weekly jsonb := '{"weekdays":[2,4],"startMinute":900,"endMinute":930}';
  preference jsonb := '{"contextKind":"place","context":{"place":"work","load":"light","stance":"avoid"}}';
begin
  if exists (select from pg_proc where pronamespace = 'public'::regnamespace and
      proname in ('fm_mcp_get_introduction','fm_mcp_answer_introduction') and pronargs > 1
      and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')
        or not has_function_privilege('service_role',oid,'execute')))
    or has_table_privilege('authenticated','fm_private.dialogue_candidates','select')
    or has_table_privilege('anon','fm_private.dialogue_candidates','insert')
    or not (select relrowsecurity from pg_class where oid = 'fm_private.dialogue_candidates'::regclass)
    or has_column_privilege('anon','public.fm_tasks','project','select')
    or exists (select from unnest(array['select','insert','update']) perm
      where not has_column_privilege('authenticated','public.fm_tasks','project',perm))
    then raise exception '対話の権限に不備'; end if;
  for client in 1..2 loop
    k := md5(case when client = 1 then 'intake-one' else 'intake-two' end);
    set local role authenticated;
    session := public.fm_begin_introduction(k::uuid,keys,false);
    sid := (session->>'id')::uuid;
    if client = 1 then
      first_id := sid;
    else
      update public.fm_profiles set ai_consent_version = 'ai-v3', ai_consent_at = now() where user_id = auth.uid();
    end if;
    if session->>'phase' is distinct from 'waiting'
      or public.fm_begin_introduction(k::uuid,array['tasks'],false)->>'error' is distinct from 'conflict'
      then raise exception '全質問を開始できないか、異なる端末の対話を開示した'; end if;
    for i in 1..8 loop
      set local role anon;
      result := public.fm_mcp_get_introduction(k);
      if result#>>'{question,key}' is distinct from keys[i] or result#>>'{question,limit}' is distinct from '12'
        or (result->>'remaining')::int is distinct from 9-i or result ?| array['display_name','ai_consent_at','titles']
        then raise exception '8問の順序、上限、開示範囲が不正 %',i; end if;
      if client = 1 then prompts := prompts || (result->'question');
      elsif result->'question' is distinct from prompts->(i-1) then raise exception '接続によって問いが異なる'; end if;
      set local role service_role;
      digest := repeat(md5(k||i::text),2);
      info := public.fm_mcp_get_introduction(k,sid,keys[i],0,digest);
      if info->>'ai_consent_version' is distinct from (case when client = 1 then 'ai-v2' else 'ai-v3' end)
        or info->>'limit' is distinct from '12'
        or public.fm_mcp_get_introduction(md5('intake-three'),sid,keys[i],0,digest)->>'error' is distinct from 'inactive'
        then raise exception '読み取り前に対話の所有接続と同意を確認できない'; end if;
      if info->'titles' is distinct from (case when client = 2 and keys[i] = 'tools'
        then '["図面を整える","原稿を見直す","文房具をそろえる"]'::jsonb else 'null'::jsonb end)
        then raise exception '候補の照合には最後の回答でだけ用件を渡す'; end if;
      items := case keys[i]
        when 'projects' then '[{"text":"星図、制作、試作中","project":"星図","basis":"user_said","masked":false},
          {"text":"展示、広報、準備中","project":"展示","basis":"user_said","masked":false}]'::jsonb
        when 'people' then '[{"text":"編集担当に図面を返す","project":"星図","basis":"inferred","masked":false}]'
        when 'tasks' then case when client = 1 then
          '[{"text":"図面を整える","project":"星図","basis":"user_said","evidence":"下書き済み","masked":false},
            {"text":"原稿を見直す","project":"星図","basis":"inferred","masked":false}]'::jsonb
          else '[{"text":"図面を整える","basis":"user_said","due_on":"2028-03-04","masked":false},
            {"text":"原稿を見直す","project":"星図","basis":"user_said","due_on":"2028-04-10","masked":false,"evidence":"初稿を書き終えた"},
            {"text":"文房具をそろえる","project":"展示","basis":"user_said","due_on":"2028-04-01","masked":false}]' end
        when 'routine' then jsonb_build_array(jsonb_build_object('text','週に二度の集まり','basis','user_said','masked',false,'condition',weekly))
        when 'rhythm' then jsonb_build_array(jsonb_build_object('text','職場では細かい作業がはかどらない','basis','user_said',
          'masked',false,'condition',preference))
        else '[]' end;
      result := public.fm_mcp_answer_introduction(k,sid,keys[i],items,dropped,0,digest,null);
      if (result->>'received')::int is distinct from jsonb_array_length(items)
        or public.fm_mcp_get_introduction(k,sid,keys[i],0,digest)->'receipt' is distinct from result
        or public.fm_mcp_answer_introduction(k,sid,keys[i],items,dropped,0,digest,null) is distinct from result
        then raise exception '回答の受理または再送が不正 %',i; end if;
    end loop;
    if client = 1 then
      set local role authenticated;
      session := public.fm_read_introduction(sid);
      if session->>'phase' is distinct from 'talking' or jsonb_array_length(session->'turns') <> 8
        or session#>>'{turns,3,follow_ups,0,state}' is distinct from 'asked'
        or session#>'{turns,2,follow_ups}' is distinct from '[]'::jsonb
        or exists (select from public.fm_tasks)
        then raise exception '深掘り前に候補が作られたか、端末への応答が不正'; end if;
      for n in 1..3 loop
        set local role anon;
        if public.fm_mcp_get_introduction(k)->'question' is distinct from result->'next'
          or (result#>>'{next,follow_up}')::int is distinct from n or result#>>'{next,key}' is distinct from 'tasks'
          or position((array['図面を整える','展示','ここまでに出ていない'])[n] in result#>>'{next,text}') = 0
          then raise exception '深掘りの問いか再開先が不正 %',n; end if;
        set local role service_role;
        digest := repeat(md5('extra'||n::text),2);
        info := public.fm_mcp_get_introduction(k,sid,'tasks',n,digest);
        if info->'titles' is distinct from (case when n = 3
          then '["図面を整える","原稿を見直す","見本を掲示する"]'::jsonb else 'null'::jsonb end)
          then raise exception '深掘りの最終回答前に照合したか、対象の用件が欠けている'; end if;
        if public.fm_mcp_answer_introduction(k,sid,'tasks','[]',dropped,0,digest,null)->>'error' is distinct from 'conflict'
          then raise exception '古い問いへの回答を深掘りに使った'; end if;
        items := (array[
          '[{"text":"図面を整える","basis":"user_said","due_on":"2028-03-03","masked":false}]',
          '[{"text":"見本を掲示する","basis":"user_said","masked":false}]',
          '[{"text":"文房具をそろえる","basis":"inferred","masked":false}]'
        ])[n]::jsonb;
        result := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped,n,digest,null);
        if public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped,n,digest,null) is distinct from result
          then raise exception '深掘りの再送が次の問いを進めた'; end if;
      end loop;
    end if;
    set local role authenticated;
    session := public.fm_read_introduction(sid);
    if result->'next' is distinct from 'null'::jsonb or session->>'phase' is distinct from 'review'
      or (select count(*) from public.fm_tasks where status = 'inbox' and source = 'mcp' and not decompose_failed) <> 4
      or exists (select from public.fm_tasks where status = 'open') or exists (select from public.fm_task_steps)
      or exists (select from public.fm_task_nodes) then raise exception '候補の件数、状態か終了が不正'; end if;
    if client = 1 then
      candidate_id := (session#>>'{turns,3,items,0,created_task}')::uuid;
      if jsonb_array_length(session#>'{turns,3,follow_ups}') <> 3
        or session#>>'{turns,3,follow_ups,2,state}' is distinct from 'answered'
        or session#>>'{turns,3,items,2,project}' is distinct from '展示' or session#>>'{turns,3,items,3,project}' is not null
        or not exists (select from public.fm_tasks t join public.fm_task_origins o on o.task_id = t.id
          where t.id = candidate_id and t.project = '星図' and t.due_at = '2028-03-03 23:59+09' and o.excerpt = '下書き済み')
        then raise exception '元の問いへの統合、締切または進み具合が不正'; end if;
      perform public.fm_decide_introduction(sid,(session#>>'{turns,4,items,0,id}')::uuid,true,null,null);
      perform public.fm_decide_introduction(sid,(session#>>'{turns,5,items,0,id}')::uuid,true,null,null);
      if not exists (select from public.fm_context_items where structured = weekly and status = 'accepted')
        or not exists (select from public.fm_context_items where structured = preference and status = 'accepted')
        then raise exception '言い回しに依存せず、読み取った条件を反映できない'; end if;
      perform public.fm_close_introduction(first_id);
    else
      if (session#>>'{turns,3,items,0,created_task}')::uuid is distinct from candidate_id or session#>>'{turns,3,items,0,due_on}' is not null
        or not exists (select from public.fm_tasks where id = candidate_id and project = '星図' and due_at is null)
        or not exists (select from public.fm_tasks t join public.fm_task_origins o on o.task_id = t.id
          where t.title = '原稿を見直す' and t.due_at = '2028-04-10 23:59+09' and o.excerpt = '初稿を書き終えた')
        or not exists (select from public.fm_tasks where title = '文房具をそろえる' and project = '展示')
        then raise exception '2接続で重複したか、締切の相違・不足またはプロジェクトの不足を扱えない'; end if;
      item_id := (session#>>'{turns,3,items,1,id}')::uuid;
      session := public.fm_decide_introduction(sid,item_id,false,null,null);
      if session#>>'{turns,3,items,1,created_task}' is not null or exists (select from public.fm_tasks where title = '原稿を見直す')
        then raise exception '見送り後も候補が残った'; end if;
    end if;
  end loop;
  set local role authenticated;
  k := md5('intake-three');
  sid := (public.fm_begin_introduction(k::uuid,array['tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  perform public.fm_mcp_answer_introduction(k,sid,'tasks',
    '[{"text":"図面を整える","basis":"user_said","due_on":"2028-03-03","masked":false}]',dropped);
  set local role authenticated;
  if not exists (select from public.fm_tasks where id = candidate_id and due_at is null)
    then raise exception '3回目の回答で不一致の締切が復活した'; end if;
  begin
    update public.fm_tasks set project = repeat('図',61) where id = candidate_id;
    raise exception '61字のプロジェクトが通った';
  exception when check_violation then null;
  end;
  update public.fm_tasks set project = repeat('図',60) where id = candidate_id;
  perform set_config('request.jwt.claim.sub',md5('intake-other')::uuid::text,true);
  if exists (select project from public.fm_tasks where id = candidate_id) then raise exception '別人がプロジェクトを読めた'; end if;
  update public.fm_tasks set project = null where id = candidate_id;
  if found then raise exception '別人がプロジェクトを書き換えた'; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub',md5('intake')::uuid::text,true);
do $$
declare
  k text := md5('intake-one');
  sid uuid;
  items jsonb;
  reply jsonb;
  dropped jsonb := '{"invalid":0,"duplicate":0}';
  candidate uuid;
begin
  set local role authenticated;
  sid := (public.fm_begin_introduction(k::uuid,array['people','tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  reply := public.fm_mcp_answer_introduction(k,sid,'people','[
    {"text":"編集担当に原稿を渡す","basis":"user_said","masked":false},
    {"text":"窓口に質問する","basis":"inferred","masked":false,"project":"架空町一丁目"},
    {"text":"制作担当と相談する","basis":"inferred","masked":false,"evidence":"健康の話"}
  ]',dropped);
  if reply->>'received' is distinct from '1' or reply#>>'{dropped,invalid}' is distinct from '2'
    then raise exception 'DBで除いた項目と一緒に安全な項目も落ちた'; end if;
  select jsonb_agg(jsonb_build_object('text','図版'||i||'を清書する','masked',false,'basis','user_said','due_on','2028-05-06'))
    into items from generate_series(1,12) i;
  if public.fm_mcp_answer_introduction(k,sid,'tasks',items || (items->0),dropped)->>'error' is distinct from 'invalid'
    or public.fm_mcp_answer_introduction(k,sid,'tasks',jsonb_set(items,'{0,project}',to_jsonb(repeat('長',61))),dropped)->>'error'
      is distinct from 'invalid' then raise exception '件数またはプロジェクトの上限を超えた'; end if;
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
  if reply->>'received' is distinct from '12' or reply->'next' is distinct from 'null'::jsonb then
    raise exception '12件の用件を受け取れない'; end if;
  set local role authenticated;
  reply := public.fm_read_introduction(sid);
  if (select count(distinct i->>'created_task') from jsonb_array_elements(reply#>'{turns,1,items}') i) <> 12
    or (select count(*) from public.fm_tasks where title like '図版%' and status = 'inbox') <> 12
    then raise exception '通常の提案の1回10件を越えた用件が欠落した'; end if;
  candidate := (reply#>>'{turns,1,items,0,created_task}')::uuid;
  update public.fm_tasks set status = 'open' where id = candidate;
  perform public.fm_decide_introduction(sid,(reply#>>'{turns,1,items,0,id}')::uuid,false,null,null);
  if not exists (select from public.fm_tasks where id = candidate and status = 'open')
    then raise exception '通話で確定したタスクを後からの見送りで消した'; end if;
  perform public.fm_close_introduction(sid);
  reset role;
  if (select count(*) from fm_private.mcp_writes where user_id = md5('intake')::uuid and action = 'introduction') <> 16
    or exists (select from fm_private.mcp_writes where user_id = md5('intake')::uuid and action = 'inbox')
    then raise exception '重複や見送りで候補の作成枠が変わった'; end if;
end $$;
rollback;

\ir introduction_limits.sql
\ir introduction_matching.sql
