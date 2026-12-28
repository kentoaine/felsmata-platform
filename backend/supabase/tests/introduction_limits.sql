\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('introduction-limits')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('introduction-limits')::uuid,'ai-v3',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  select md5('limit-'||i)::uuid,md5('introduction-limits')::uuid,'limit-'||i,'作図用AI','example.invalid','schedule context'
  from generate_series(1,6) i;
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5('limit-'||i),md5('limit-'||i)::uuid,'access',now()+interval '1 hour' from generate_series(1,6) i;
set local request.method = 'POST';
select set_config('request.jwt.claim.sub',md5('introduction-limits')::uuid::text,true);

do $$
declare
  u uuid := md5('introduction-limits')::uuid;
  k text := md5('limit-1');
  sid uuid;
  candidate uuid;
  items jsonb;
  reply jsonb;
  dropped jsonb := '{"invalid":0,"duplicate":0}';
  ordinary jsonb := '[{"title":"紙を買う","origin":{"kind":"chat","label":"初回の対話"}}]';
  queries jsonb;
  model text := 'sarashina3-embedding';
begin
  set local role anon;
  for i in 1..19 loop perform public.fm_mcp_add_task(k,'印刷する資料'||i); end loop;
  for n in 1..5 loop
    k := md5('limit-'||n);
    set local role authenticated;
    sid := (public.fm_begin_introduction(k::uuid,array['people','tasks'],false)->>'id')::uuid;
    set local role anon;
    perform public.fm_mcp_get_introduction(k);
    set local role service_role;
    perform public.fm_mcp_answer_introduction(k,sid,'people','[]',dropped);
    select jsonb_agg(jsonb_build_object('text','図版'||i||'を仕上げる','basis','user_said',
      'masked',false,'due_on','2028-03-04') order by i) into items from generate_series(12*n-11,12*n) i;
    reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
    if reply ? 'limited' or reply->>'received' is distinct from '12'
      then raise exception '通常提案の枠か別の接続で対話の60件が欠けた %',n; end if;
    set local role authenticated;
    reply := public.fm_read_introduction(sid);
    if (select count(distinct x->>'created_task') from jsonb_array_elements(reply#>'{turns,1,items}') x) <> 12
      then raise exception '接続ごとの12件が保存されなかった'; end if;
    if n = 1 then
      candidate := (reply#>>'{turns,1,items,0,created_task}')::uuid;
      set local role anon;
      if public.fm_mcp_propose_tasks(k,ordinary)#>>'{0,status}' is distinct from 'created'
        or public.fm_mcp_propose_tasks(k,jsonb_set(ordinary,'{0,title}','"紙を折る"'))#>>'{0,status}' is distinct from 'limit'
        then raise exception '通常提案の20件に対話が混ざったか、出どころで枠を選べた'; end if;
    end if;
  end loop;
  reset role;
  if (select count(*) from fm_private.mcp_writes where user_id = u and action = 'inbox') <> 20
    or (select count(*) from fm_private.mcp_writes where user_id = u and action = 'introduction') <> 60
    then raise exception '接続をまたぐ作成数が違う'; end if;
  k := md5('limit-6');
  select jsonb_build_object('model',model,'hashes',jsonb_agg(h),
    'values',jsonb_agg(jsonb_build_object('text_hash',h,'embedding',array[1] || array_fill(0,array[1535]))))
    into queries from (select fm_private.task_query_hash(title) h
      from unnest(array['図版1を仕上げる','挿絵1を完成させる']) title) t;
  set local role anon;
  reply := public.fm_mcp_proposal_context(k,model,array['挿絵1を完成させる']);
  if reply->>'ai_consent_version' is distinct from 'ai-v3' then raise exception '上限に達して候補の検索が止まった'; end if;
  set local role authenticated;
  sid := (public.fm_begin_introduction(k::uuid,array['tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  items := '[{"text":"図版61を仕上げる","basis":"user_said","masked":false},
    {"text":"挿絵1を完成させる","project":"図録","basis":"user_said","masked":false,"due_on":"2028-03-05"}]';
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped,0,repeat(md5(k),2),queries);
  if reply->>'limited' is distinct from '1' then raise exception '上限後に重複分を新規作成に数えた'; end if;
  set local role authenticated;
  reply := public.fm_read_introduction(sid);
  if reply#>'{turns,0,items,0,created_task}' is distinct from 'null'::jsonb
    or reply#>>'{turns,0,items,1,created_task}' is distinct from candidate::text
    or not exists (select from public.fm_tasks where id = candidate and project = '図録' and due_at is null)
    or (select count(*) from public.fm_tasks) <> 80 then raise exception '上限後の検索、補完、締切の照合が不正'; end if;
  reset role;
  update fm_private.mcp_writes set written_at = now() - interval '25 hours'
    where ctid = (select ctid from fm_private.mcp_writes where user_id = u and action = 'introduction' limit 1);
  if fm_private.mcp_remaining(u,'introduction') <> 1 or fm_private.mcp_remaining(u,'inbox') <> 0
    then raise exception '24時間を過ぎた枠だけが戻らなかった'; end if;
  if exists (select from pg_proc where pronamespace = 'fm_private'::regnamespace
      and proname in ('mcp_inbox_task','mcp_propose_tasks','mcp_title_match') and pronargs >= 4
      and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')
        or has_function_privilege('service_role',oid,'execute')))
    then raise exception '非公開の書き込み枠を外から指定できる'; end if;
end $$;
rollback;
