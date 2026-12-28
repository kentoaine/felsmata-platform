-- 対話の件数制約を広げ、質問表を更新する。既存の対話と項目は保持する。
-- 見送りで削除するのは、この対話機能が作り、まだ受信箱にある本人の候補だけ。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_tasks add column project text check (char_length(project) between 1 and 60);

update fm_private.dialogue_questions set position = position + 10;
insert into fm_private.dialogue_questions(key,position,ask,hint) values
  ('role',1,'ふだん何をしている人？ 立場と、いま力を入れていることは？','所属の固有名は省く'),
  ('projects',2,'いま関わっているプロジェクトを全部あげると？ それぞれの目的、本人の役割、段階、次の区切りは？','呼び名は用件にも同じものを使う'),
  ('people',3,'それぞれで誰と関わっている？ 相手に何を、いつまでに返すことになっている？','人は氏名ではなく役割で書く'),
  ('tasks',4,'本人が抱えている用件をプロジェクトごとに全部あげると？ 締切と、どこまで進んでいるかは？','どこにも属さない用件も含める。本人が明言した締切だけ年月日を書く'),
  ('routine',5,'毎週きまっている予定は？ 曜日と時間帯は？','開始と終了が分かれば両方を書く'),
  ('rhythm',6,'集中しやすい時間帯と場所は？ 進みにくい時間帯と場所は？','場所は自宅、学校、職場、出先などの種類で書く'),
  ('blockers',7,'止まっている用件と、その理由は？ 後回しになりがちなのはどんな作業？','分かれば用件ごとに書く'),
  ('tools',8,'どの作業に、どの道具を使っている？','作業と道具を組にして書く')
on conflict (key) do update set position = excluded.position, ask = excluded.ask, hint = excluded.hint;

alter table fm_private.dialogues
  add column follow_ups jsonb not null default '[]' check (jsonb_array_length(follow_ups) <= 3),
  drop constraint dialogues_questions_check,
  add check (cardinality(questions) between 1 and 8),
  drop constraint dialogues_check,
  add check (current_turn between 0 and cardinality(questions) + jsonb_array_length(follow_ups) + 1);

alter table fm_private.dialogue_items
  drop constraint dialogue_items_position_check,
  add check (position between 1 and 12),
  add column project text check (project is null or fm_private.mcp_material_ok(project,60)),
  add column plan_condition jsonb check (plan_condition is null or (
    question in ('routine','rhythm') and not plan_condition ? 'blocksCalls' and (plan_condition->'context' ? 'name') is not true
    and fm_private.context_structured_ok(case question when 'routine' then 'routine' else 'preference' end,plan_condition)));
create index fm_dialogue_candidate_items on fm_private.dialogue_items(created_task) where created_task is not null;

-- 対話本文を消した後も、締切の不一致を「まだ聞いていない」と区別する。
create table fm_private.dialogue_candidates (
  task_id uuid primary key references public.fm_tasks(id) on delete cascade,
  due_conflict boolean not null default false
);
alter table fm_private.dialogue_candidates enable row level security;
revoke all on fm_private.dialogue_candidates from public, anon, authenticated, service_role;

create or replace function fm_private.dialogue_access(p_grant uuid, p_token_hash text, out allowed_grant uuid, out error jsonb)
language plpgsql security invoker set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype;
  u uuid;
begin
  error := '{"error":"inactive"}';
  if nullif(current_setting('request.method',true),'') <> 'POST' then return; end if;
  if p_token_hash is null then
    u := auth.uid();
    if u is null or (auth.jwt()->>'is_anonymous')::boolean then return; end if;
  else
    g := fm_private.mcp_grant(p_token_hash);
    u := g.user_id;
    p_grant := g.id;
  end if;

  select * into g from public.fm_mcp_grants
    where id = p_grant and user_id = u and revoked_at is null for no key update;
  if not found then return; end if;
  delete from fm_private.dialogues where grant_id = g.id and expires_at <= clock_timestamp();
  if g.scope = 'link_pending' and g.link_client is not null then
    if p_token_hash is not null or g.created_at + interval '15 minutes' <= clock_timestamp() then return; end if;
  elsif not fm_private.mcp_writes_context(g) then
    error := '{"error":"insufficient_scope"}';
    return;
  end if;
  perform from public.fm_profiles where user_id = u for share;
  if not found then return; end if;
  if p_token_hash is not null and not exists (select from fm_private.mcp_tokens
    where token_hash = p_token_hash and grant_id = g.id and kind = 'access' and expires_at > clock_timestamp())
    then return; end if;
  allowed_grant := g.id;
  error := null;
exception when invalid_authorization_specification then
  error := '{"error":"inactive"}';
end $$;

create function fm_private.dialogue_limit(keys text[]) returns int
language sql immutable set search_path = '' as $$
  select case when cardinality(keys) > 5 or 'people' = any(keys) then 12 else 3 end
$$;

create function fm_private.dialogue_prompt(d fm_private.dialogues) returns jsonb
language sql stable set search_path = '' as $$
  select case when d.current_turn <= cardinality(d.questions) then
    fm_private.dialogue_question(d.questions[d.current_turn]) || jsonb_build_object('limit',fm_private.dialogue_limit(d.questions))
  when d.current_turn <= cardinality(d.questions) + jsonb_array_length(d.follow_ups) then
    jsonb_build_object('key','tasks','limit',12,'follow_up',d.current_turn - cardinality(d.questions),
      'text',d.follow_ups->(d.current_turn - cardinality(d.questions) - 1)->>'ask') end
$$;

create function fm_private.dialogue_follow_ups(d fm_private.dialogues) returns jsonb
language sql stable set search_path = '' as $$
  with items as (
    select * from fm_private.dialogue_items where dialogue_id = d.id and answer <> 'declined'
  ), tasks as (select * from items where question = 'tasks'),
  gaps as (
    select 1 priority, position, jsonb_build_object('task',id,'ask','「' || statement || '」の締切は分かる？ 本人が明言した年月日だけ教えて。') prompt
      from tasks where due_on is null
    union all
    select 2, position, jsonb_build_object('project',project,'ask','「' || project || '」で本人がやることは？ 締切や進み具合は？')
      from items p where question = 'projects' and project is not null
        and not exists (select from tasks t where fm_private.mcp_title_key(t.project) = fm_private.mcp_title_key(p.project))
    union all
    select 3, 1, jsonb_build_object('ask','ここまでに出ていない用件は？ プロジェクトに属さないものも教えて。')
      where not exists (select from tasks where project is null)
  )
  select coalesce(jsonb_agg(prompt order by n,priority),'[]') from (
    select prompt, priority, row_number() over (partition by priority order by position) n from gaps
      where fm_private.dialogue_limit(d.questions) = 12 and 'tasks' = any(d.questions)
        and (priority = 1 or (select count(*) from tasks) < 12)
      order by n,priority limit 3
  ) ranked
$$;

create or replace function fm_private.dialogue_result(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id',d.id,'expires_at',d.expires_at,'client',coalesce(g.link_client,'other'),'source_label',g.client_name,
    'phase',case when d.current_turn = 0 then 'waiting'
      when d.current_turn <= cardinality(d.questions) + jsonb_array_length(d.follow_ups) then 'talking'
      when exists (select from fm_private.dialogue_items where dialogue_id = d.id and answer = 'pending') then 'review'
      else 'done' end,
    'turns',coalesce((
      select jsonb_agg(jsonb_build_object(
        'question',q.key,'ask',q.ask,'state',case when t.n = d.current_turn then 'asked' else 'answered' end,
        'items',coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',a.id,'text',a.statement,'basis',a.basis,'evidence',a.evidence,
            'due_on',case when task.id is null then a.due_on else (task.due_at at time zone 'Asia/Tokyo')::date end,
            'answer',a.answer,'masked',a.masked,'created_task',a.created_task)
            || case when fm_private.dialogue_limit(d.questions) = 12 then jsonb_build_object('project',coalesce(task.project,a.project))
              else '{}' end order by a.position)
          from fm_private.dialogue_items a left join public.fm_tasks task on task.id = a.created_task
            and task.user_id = g.user_id and task.status = 'inbox'
          where a.dialogue_id = d.id and a.question = q.key
        ),'[]'::jsonb))
        || case when fm_private.dialogue_limit(d.questions) = 12 then jsonb_build_object('follow_ups',coalesce((
          select jsonb_agg(jsonb_build_object('ask',f.item->>'ask',
            'state',case when f.n + cardinality(d.questions) = d.current_turn then 'asked' else 'answered' end) order by f.n)
          from jsonb_array_elements(d.follow_ups) with ordinality f(item,n)
          where q.key = 'tasks' and f.n + cardinality(d.questions) <= d.current_turn
        ),'[]'::jsonb)) else '{}' end order by t.n)
      from unnest(d.questions) with ordinality t(key,n) join fm_private.dialogue_questions q using (key)
      where t.n <= d.current_turn
    ),'[]'::jsonb))
  from fm_private.dialogues d join public.fm_mcp_grants g on g.id = d.grant_id where d.id = p_id
$$;

create or replace function public.fm_begin_introduction(p_grant uuid,p_questions text[],p_follow_up boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  ordered text[];
  session_id uuid;
  session_limit int;
begin
  select array_agg(key order by position) into ordered from fm_private.dialogue_questions where key = any(p_questions);
  if p_questions is null or cardinality(p_questions) not between 1 and 8 or p_follow_up is null
    or cardinality(ordered) is distinct from cardinality(p_questions) then return '{"error":"invalid"}'; end if;
  select * into access from fm_private.dialogue_access(p_grant,null);
  if access.error is not null then return access.error; end if;
  delete from fm_private.dialogues d where d.grant_id = p_grant and current_turn > cardinality(questions) + jsonb_array_length(follow_ups)
    and not exists (select from fm_private.dialogue_items where dialogue_id = d.id and answer = 'pending');
  select id,fm_private.dialogue_limit(questions) into session_id,session_limit from fm_private.dialogues where grant_id = p_grant;
  if found and session_limit <> fm_private.dialogue_limit(ordered) then return '{"error":"conflict"}'; end if;
  if not found then
    insert into fm_private.dialogues(grant_id,questions,expires_at)
      values (p_grant,ordered,clock_timestamp() + case when p_follow_up then interval '24 hours' else interval '30 minutes' end)
      returning id into session_id;
  end if;
  return fm_private.dialogue_result(session_id);
end $$;

create or replace function fm_private.next_dialogue_question(p_token_hash text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  access record;
  d fm_private.dialogues%rowtype;
begin
  if p_token_hash is null then return '{"error":"inactive"}'; end if;
  select * into access from fm_private.dialogue_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into d from fm_private.dialogues where grant_id = access.allowed_grant;
  if not found then return null; end if;
  if d.current_turn > cardinality(d.questions) + jsonb_array_length(d.follow_ups) or d.expires_at <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  if d.current_turn = 0 then
    update fm_private.dialogues set current_turn = 1 where id = d.id returning * into d;
  end if;
  return jsonb_build_object('id',d.id,'expires_at',d.expires_at,
    'question',fm_private.dialogue_prompt(d),
    'remaining',cardinality(d.questions) + jsonb_array_length(d.follow_ups) - d.current_turn + 1);
end $$;

-- 外部モデルを呼ぶ前に、同じ接続の現在の問いか、直前の再送かを確かめる。
create function public.fm_mcp_get_introduction(
  p_token_hash text,p_id uuid,p_question text,p_follow_up int,p_digest text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  d fm_private.dialogues%rowtype;
  prompt jsonb;
  extra jsonb;
begin
  if p_token_hash is null then return '{"error":"inactive"}'; end if;
  select * into access from fm_private.dialogue_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into d from fm_private.dialogues where grant_id = access.allowed_grant and id = p_id;
  if not found or d.current_turn = 0 or d.expires_at <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  if (p_digest ~ '^[0-9a-f]{64}$') is not true then return '{"error":"invalid"}'; end if;
  if d.last_digest = extensions.digest(jsonb_build_array(p_question,p_follow_up,p_digest)::text,'sha256') then
    return jsonb_build_object('receipt',d.last_receipt);
  end if;
  prompt := fm_private.dialogue_prompt(d);
  if prompt is null then return '{"error":"inactive"}'; end if;
  if prompt->>'key' is distinct from p_question or coalesce((prompt->>'follow_up')::int,0) is distinct from p_follow_up then
    return jsonb_build_object('error','conflict','question',prompt);
  end if;
  if p_follow_up > 0 then extra := d.follow_ups->(p_follow_up - 1); end if;
  return (select jsonb_build_object(
    'limit',fm_private.dialogue_limit(d.questions),'ai_consent_version',p.ai_consent_version,'ai_consent_at',p.ai_consent_at,
    'display_name',p.display_name,'project',extra->>'project',
    'task',(select statement from fm_private.dialogue_items where dialogue_id = d.id and id = (extra->>'task')::uuid),
    'titles',case when d.current_turn = cardinality(d.questions) + jsonb_array_length(d.follow_ups)
      and (p_follow_up > 0 or p_question = 'tasks' or fm_private.dialogue_follow_ups(d) = '[]')
      then array(select statement from fm_private.dialogue_items where dialogue_id = d.id and question = 'tasks'
        and answer <> 'declined' order by position) end)
    from public.fm_mcp_grants g join public.fm_profiles p on p.user_id = g.user_id where g.id = d.grant_id);
end $$;

create function fm_private.dialogue_propose(d fm_private.dialogues, token text, queries jsonb) returns int
language plpgsql security invoker set search_path = '' as $$
declare
  u uuid := (select user_id from public.fm_mcp_grants where id = d.grant_id);
  batch record;
  proposal record;
  item fm_private.dialogue_items%rowtype;
  candidate uuid;
  existing_due date;
  conflict boolean;
  limited int := 0;
begin
  for batch in
    select array_agg(id order by position) ids, jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'title',statement,'due_at',(due_on + time '23:59') at time zone 'Asia/Tokyo',
      'origin',jsonb_build_object('kind','chat','label','初回の対話',
        'excerpt',case when fm_private.dialogue_limit(d.questions) = 12 then evidence end))) order by position) proposals
    from fm_private.dialogue_items where dialogue_id = d.id and question = 'tasks' and answer in ('pending','accepted')
    group by (position-1)/10 order by (position-1)/10
  loop
    for proposal in select * from jsonb_array_elements(public.fm_mcp_propose_tasks(token,batch.proposals,queries))
      with ordinality r(result,n)
    loop
      select * into strict item from fm_private.dialogue_items where id = batch.ids[proposal.n];
      if proposal.result->>'status' in ('limit','invalid') then
        limited := limited + 1;
        continue;
      end if;
      candidate := (proposal.result->>'id')::uuid;
      if proposal.result->>'status' = 'created' then
        insert into fm_private.dialogue_candidates(task_id) values (candidate);
      end if;
      select (t.due_at at time zone 'Asia/Tokyo')::date,c.due_conflict into existing_due,conflict
        from public.fm_tasks t join fm_private.dialogue_candidates c on c.task_id = t.id
        where t.id = candidate and t.user_id = u and t.status = 'inbox' and t.source = 'mcp' for update of t,c;
      if not found then
        update fm_private.dialogue_items set answer = 'exists' where id = item.id;
        continue;
      end if;
      if existing_due <> item.due_on then
        conflict := true;
        update fm_private.dialogue_candidates set due_conflict = true where task_id = candidate;
      end if;
      update public.fm_tasks set project = coalesce(project,item.project),
        due_at = case when not conflict then coalesce(due_at,(item.due_on + time '23:59') at time zone 'Asia/Tokyo') end
        where id = candidate and ((project is null and item.project is not null) or (conflict and due_at is not null)
          or (not conflict and due_at is null and item.due_on is not null));
      if fm_private.dialogue_limit(d.questions) = 12 and item.evidence is not null then
        update public.fm_task_origins set excerpt = item.evidence where task_id = candidate and excerpt is null;
      end if;
      update fm_private.dialogue_items set created_task = candidate where id = item.id;
    end loop;
  end loop;
  return limited;
end $$;

create function public.fm_mcp_answer_introduction(
  p_token_hash text,p_id uuid,p_question text,p_items jsonb,p_dropped jsonb,p_follow_up int,p_digest text,p_queries jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  info jsonb := public.fm_mcp_get_introduction(p_token_hash,p_id,p_question,p_follow_up,p_digest);
  d fm_private.dialogues%rowtype;
  item jsonb;
  extra jsonb;
  previous fm_private.dialogue_items%rowtype;
  item_limit int := (info->>'limit')::int;
  item_count int;
  received int := 0;
  limited int := 0;
  remaining int;
  receipt jsonb;
begin
  if info ? 'error' then return info; end if;
  if info ? 'receipt' then return info->'receipt'; end if;
  select * into strict d from fm_private.dialogues where id = p_id;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_dropped) is distinct from 'object'
    or p_dropped - array['invalid','duplicate'] <> '{}'
    or not fm_private.context_minute_ok(p_dropped->'invalid',0,2000)
    or not fm_private.context_minute_ok(p_dropped->'duplicate',0,2000)
    or jsonb_array_length(p_items) > item_limit then return '{"error":"invalid"}'; end if;
  if p_follow_up > 0 then extra := d.follow_ups->(p_follow_up - 1); end if;
  select count(*) into item_count from fm_private.dialogue_items where dialogue_id = p_id and question = p_question;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' or item - array['text','basis','evidence','due_on','masked','project','condition'] <> '{}'
      or (item->>'basis' in ('user_said','inferred')) is not true
      or jsonb_typeof(item->'masked') is distinct from 'boolean'
      or jsonb_typeof(item->'text') is distinct from 'string' or char_length(item->>'text') not between 1 and 120
      or (item ? 'evidence' and (jsonb_typeof(item->'evidence') <> 'string' or char_length(item->>'evidence') not between 1 and 160))
      or (item ? 'project' and (jsonb_typeof(item->'project') <> 'string' or char_length(item->>'project') not between 1 and 60))
      or (item ? 'due_on' and (p_question <> 'tasks' or item->>'basis' <> 'user_said'
        or (item->>'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') is not true
        or not pg_input_is_valid(item->>'due_on','date'))) then return '{"error":"invalid"}'; end if;
  end loop;
  for item in select value from jsonb_array_elements(p_items) loop
    if not fm_private.mcp_material_ok(item->>'text',120)
      or (item ? 'evidence' and not fm_private.mcp_material_ok(item->>'evidence',160))
      or (item ? 'project' and not fm_private.mcp_material_ok(item->>'project',60)) then
      p_dropped := p_dropped || jsonb_build_object('invalid',(p_dropped->>'invalid')::int + 1);
      continue;
    end if;
    if p_follow_up > 0 then
      select * into previous from fm_private.dialogue_items where dialogue_id = d.id and question = 'tasks'
        and (id = (extra->>'task')::uuid or fm_private.mcp_title_key(statement) = fm_private.mcp_title_key(item->>'text'))
        order by (id = (extra->>'task')::uuid) desc,position limit 1;
      if found then
        if previous.answer <> 'declined' then
          update fm_private.dialogue_items set
            due_on = coalesce(due_on,(item->>'due_on')::date),
            basis = case when item ? 'due_on' then 'user_said' else basis end,
            project = coalesce(project,extra->>'project',item->>'project'), evidence = coalesce(evidence,item->>'evidence'),
            masked = masked or (item->>'masked')::boolean where id = previous.id;
          received := received + 1;
        end if;
        continue;
      end if;
    end if;
    if item_count >= item_limit then
      limited := limited + 1;
      continue;
    end if;
    item_count := item_count + 1;
    insert into fm_private.dialogue_items(dialogue_id,question,position,statement,basis,evidence,due_on,masked,project,plan_condition)
      values (d.id,p_question,item_count,item->>'text',item->>'basis',item->>'evidence',(item->>'due_on')::date,
        (item->>'masked')::boolean,coalesce(extra->>'project',item->>'project'),item->'condition');
    received := received + 1;
  end loop;
  if d.current_turn = cardinality(d.questions) then d.follow_ups := fm_private.dialogue_follow_ups(d); end if;
  remaining := cardinality(d.questions) + jsonb_array_length(d.follow_ups) - d.current_turn;
  if remaining = 0 then
    limited := limited + fm_private.dialogue_propose(d,p_token_hash,p_queries);
    d.expires_at := clock_timestamp() + interval '24 hours';
  end if;
  d.current_turn := d.current_turn + 1;
  receipt := jsonb_build_object('received',received,'dropped',p_dropped,
    'next',fm_private.dialogue_prompt(d),'remaining',remaining);
  if limited > 0 then receipt := receipt || jsonb_build_object('limited',limited); end if;
  update fm_private.dialogues set current_turn = d.current_turn,follow_ups = d.follow_ups,expires_at = d.expires_at,
    last_digest = extensions.digest(jsonb_build_array(p_question,p_follow_up,p_digest)::text,'sha256'),last_receipt = receipt
    where id = d.id;
  return receipt;
exception when check_violation then return '{"error":"invalid"}';
end $$;

create or replace function public.fm_mcp_answer_introduction(
  p_token_hash text,p_id uuid,p_question text,p_items jsonb,p_dropped jsonb
) returns jsonb
language sql security definer set search_path = '' as $$
  select public.fm_mcp_answer_introduction(p_token_hash,p_id,p_question,p_items,p_dropped,0,
    encode(extensions.digest(jsonb_build_array(p_items,p_dropped)::text,'sha256'),'hex'),null)
$$;

create or replace function public.fm_decide_introduction(p_id uuid,p_item uuid,p_accept boolean,p_text text,p_condition jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d fm_private.dialogues%rowtype := fm_private.owned_dialogue(p_id);
  candidate fm_private.dialogue_items%rowtype;
  u uuid := auth.uid();
  final_text text;
  decision text := case when p_accept then 'accepted' else 'declined' end;
  shape jsonb;
begin
  if d.id is null then return '{"error":"inactive"}'; end if;
  select * into candidate from fm_private.dialogue_items where dialogue_id = p_id and id = p_item;
  if not found or p_accept is null or (p_condition is not null and (not p_accept or candidate.question not in ('routine','rhythm')))
    then return '{"error":"invalid"}'; end if;
  final_text := coalesce(p_text,candidate.statement);
  if not fm_private.mcp_material_ok(final_text,120) or not fm_private.dialogue_mask_ok(candidate.statement,final_text) then
    return '{"error":"invalid"}';
  end if;
  if candidate.answer <> 'pending' then
    if p_accept = (candidate.answer = 'declined') or final_text <> candidate.statement then return '{"error":"conflict"}'; end if;
    return fm_private.dialogue_result(p_id);
  end if;
  shape := coalesce(candidate.plan_condition,p_condition);
  if candidate.question = 'tasks' and candidate.created_task is not null then
    perform fm_private.mcp_remaining(u,'inbox');
    if not p_accept then
      delete from public.fm_tasks t using fm_private.dialogue_candidates c
        where t.id = candidate.created_task and t.id = c.task_id and t.user_id = u and t.status = 'inbox' and t.source = 'mcp';
    elsif final_text <> candidate.statement then
      update public.fm_tasks t set title = final_text from fm_private.dialogue_candidates c
        where t.id = candidate.created_task and t.id = c.task_id and t.user_id = u and t.status = 'inbox' and t.source = 'mcp'
          and t.title = candidate.statement;
      if found then update public.fm_task_origins set excerpt = null where task_id = candidate.created_task; end if;
    end if;
  elsif p_accept and shape is not null then
    perform fm_private.mcp_remaining(u,'context');
    if d.expires_at <= clock_timestamp() then return '{"error":"inactive"}'; end if;
    decision := fm_private.dialogue_condition(u,candidate,shape);
    if decision = 'invalid' then return '{"error":"invalid"}'; end if;
  end if;
  update fm_private.dialogue_items set answer = decision,statement = final_text,
    masked = masked or final_text <> candidate.statement where id = p_item;
  return fm_private.dialogue_result(p_id);
end $$;

revoke all on function fm_private.dialogue_limit(text[]), fm_private.dialogue_prompt(fm_private.dialogues),
  fm_private.dialogue_follow_ups(fm_private.dialogues), fm_private.dialogue_propose(fm_private.dialogues,text,jsonb),
  public.fm_mcp_get_introduction(text,uuid,text,int,text),
  public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb,int,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_mcp_get_introduction(text,uuid,text,int,text),
  public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb,int,text,jsonb) to service_role;
commit;
