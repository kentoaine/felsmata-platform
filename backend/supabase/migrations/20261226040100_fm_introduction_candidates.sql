begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table fm_private.agent_introductions
  add column version smallint not null default 1 check (version in (1,2));

create table fm_private.introduction_questions (
  kind text primary key,
  question text not null
);
alter table fm_private.introduction_questions enable row level security;
revoke all on fm_private.introduction_questions from public, anon, authenticated, service_role;
insert into fm_private.introduction_questions values
  ('task', 'いま、どんな仕事を進めていますか？'),
  ('habit', 'いつも取り組んでいることはありますか？'),
  ('preference', 'どんな進め方が合っていますか？'),
  ('schedule', '計画に入れておきたい予定はありますか？');

alter table fm_private.introduction_items
  drop constraint introduction_items_pkey,
  drop constraint introduction_items_position_check,
  add column id uuid not null default gen_random_uuid() primary key,
  add unique (introduction_id, topic),
  alter column topic drop not null,
  add check (position between 1 and 12),
  add column kind text references fm_private.introduction_questions(kind),
  add column statement text,
  add column evidence text,
  add check (
    (topic is not null and kind is null and statement is null and evidence is null)
    or (topic is null and kind is not null and (due_on is null or kind = 'task')
      and fm_private.mcp_material_ok(statement,120) and fm_private.mcp_material_ok(evidence,160))
  );

create function fm_private.introduction_result(p_id uuid, p_version integer) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with visible as (
    select c.*, coalesce(c.statement,t.label) as label, t.context_kind, t.structured,
      coalesce(c.kind,case when t.task_kind is not null then 'task'
        when t.context_kind = 'project' then 'habit' else 'preference' end) as display_kind,
      ctx.id as context_id, ctx.replacement
    from fm_private.introduction_items c
    left join fm_private.introduction_topics t using (topic)
    left join public.fm_context_items ctx on ctx.id = c.review_context_id and ctx.status = 'pending' and ctx.user_id = auth.uid()
    where c.introduction_id = p_id and (p_version = 2 or c.topic is not null)
    order by c.position limit case when p_version = 2 then 12 else 3 end
  ), ranked as (
    select v.*, row_number() over (order by (v.basis = 'user_said') desc, v.due_on nulls last, v.position) as priority,
      q.question from visible v join fm_private.introduction_questions q on q.kind = v.display_kind
  )
  select jsonb_build_object('id', i.id,
    'phase', case when i.phase = 'ready' and not exists (select from visible where answer = 'pending') then 'done' else i.phase end,
    'expires_at', coalesce(i.review_until,i.send_until),
    'items', coalesce((select jsonb_agg(
      jsonb_build_object('text', c.label, 'basis', c.basis, 'due_on', c.due_on, 'answer', c.answer)
      || case when p_version = 2 then jsonb_build_object('key',coalesce(c.topic,c.id::text),'kind',c.display_kind,
          'question',c.question,'evidence',c.evidence,'first',c.priority <= 5,'observed_at',c.observed_at)
        else jsonb_build_object('topic',c.topic,'kind',case when c.display_kind = 'task' then 'task' else 'memory' end) end
      || case when c.context_kind is not null and c.answer = 'pending' then
          jsonb_build_object('intake',jsonb_build_object('kind',c.context_kind,'structured',c.structured,'observed_at',c.observed_at))
        else '{}' end
      || case when c.context_id is not null then jsonb_build_object('pending_context_id',c.context_id,'replacement',c.replacement)
        else '{}' end order by case when p_version = 2 then c.priority else c.position end)
      from ranked c), '[]'::jsonb))
    || case when p_version = 2 then jsonb_build_object('source_label',g.client_name) else '{}' end
  from fm_private.agent_introductions i join public.fm_mcp_grants g on g.id = i.grant_id
  where i.id = p_id and i.phase <> 'closed' and p_version in (1,2)
$$;

create or replace function fm_private.introduction_result(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select fm_private.introduction_result(p_id,1)
$$;

create function public.fm_begin_introduction(p_grant uuid, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  session_id uuid;
begin
  if p_version is null or p_version not in (1,2) then return '{"error":"invalid"}'; end if;
  select * into access from fm_private.introduction_access(p_grant,null);
  if access.error is not null then return access.error; end if;
  delete from fm_private.agent_introductions where grant_id = p_grant and phase in ('done','closed');
  select id into session_id from fm_private.agent_introductions where grant_id = p_grant;
  if not found then
    insert into fm_private.agent_introductions(grant_id,version) values (p_grant,p_version) returning id into session_id;
  end if;
  return fm_private.introduction_result(session_id,p_version);
end $$;

create or replace function public.fm_begin_introduction(p_grant uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.fm_begin_introduction(p_grant,1)
$$;

create function public.fm_read_introduction(p_id uuid, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return coalesce(fm_private.introduction_result((fm_private.owned_introduction(p_id)).id,p_version),'{"error":"inactive"}');
end $$;

create or replace function public.fm_mcp_get_introduction(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  i fm_private.agent_introductions%rowtype;
begin
  select * into access from fm_private.introduction_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into i from fm_private.agent_introductions where grant_id = access.allowed_grant
    and phase in ('waiting','opened') and send_until > clock_timestamp();
  if not found then return '{"error":"inactive"}'; end if;
  if i.phase = 'waiting' then update fm_private.agent_introductions set phase = 'opened' where id = i.id; end if;
  return jsonb_build_object('id',i.id,'expires_at',i.send_until)
    || case when i.version = 2 then '{"version":2}'::jsonb else '{}' end;
end $$;

create function fm_private.deliver_introduction(p_token_hash text, p_id uuid, p_items jsonb, extended boolean) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  access record;
  i fm_private.agent_introductions%rowtype;
  item jsonb;
  topics text[] := '{}';
  is_task boolean;
  previous jsonb;
begin
  select * into access from fm_private.introduction_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into i from fm_private.agent_introductions where id = p_id and grant_id = access.allowed_grant
    and phase in ('opened','ready','done') and send_until > clock_timestamp();
  if not found then return '{"error":"inactive"}'; end if;
  if extended and i.version <> 2 then return '{"error":"invalid"}'; end if;
  if extended and p_items is null then return '{"version":2}'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then return '{"error":"invalid"}'; end if;
  if jsonb_array_length(p_items) not between 1 and (case when extended then 12 else 3 end)
    then return '{"error":"invalid"}'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' or (item->>'basis' in ('user_said','inferred')) is not true
      then return '{"error":"invalid"}'; end if;
    if item ? 'topic' then
      select t.task_kind is not null into is_task from fm_private.introduction_topics t where t.topic = item->>'topic';
      if not found or item - array['topic','basis','due_on'] <> '{}' or item->>'topic' = any(topics)
        then return '{"error":"invalid"}'; end if;
      topics := array_append(topics,item->>'topic');
    else
      if not extended or item - array['kind','text','basis','evidence','due_on'] <> '{}'
        or not exists (select from fm_private.introduction_questions where kind = item->>'kind')
        or jsonb_typeof(item->'text') is distinct from 'string' or not fm_private.mcp_material_ok(item->>'text',120)
        or jsonb_typeof(item->'evidence') is distinct from 'string' or not fm_private.mcp_material_ok(item->>'evidence',160)
        then return '{"error":"invalid"}'; end if;
      is_task := item->>'kind' = 'task';
    end if;
    if item ? 'due_on' and (not is_task or item->>'basis' <> 'user_said'
      or jsonb_typeof(item->'due_on') <> 'string' or item->>'due_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or not pg_input_is_valid(item->>'due_on','date')) then return '{"error":"invalid"}'; end if;
  end loop;
  if topics @> array['morning','evening'] then return '{"error":"invalid"}'; end if;
  if i.send_until <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  if i.phase = 'opened' then
    insert into fm_private.introduction_items(introduction_id,position,topic,basis,due_on,kind,statement,evidence)
      select p_id,n,value->>'topic',value->>'basis',(value->>'due_on')::date,value->>'kind',value->>'text',value->>'evidence'
      from jsonb_array_elements(p_items) with ordinality as x(value,n);
    update fm_private.agent_introductions set phase = 'ready', review_until = clock_timestamp() + interval '24 hours'
      where id = p_id;
  else
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('topic',topic,'basis',basis,'due_on',due_on,
      'kind',kind,'text',statement,'evidence',evidence)) order by position)
      into previous from fm_private.introduction_items where introduction_id = p_id;
    if previous is distinct from p_items then return '{"error":"conflict"}'; end if;
  end if;
  return jsonb_build_object('received',jsonb_array_length(p_items));
end $$;

create or replace function public.fm_mcp_share_introduction(p_token_hash text, p_id uuid, p_items jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  select fm_private.deliver_introduction(p_token_hash,p_id,p_items,false)
$$;

create function public.fm_mcp_share_introduction_v2(p_token_hash text, p_id uuid, p_items jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  select fm_private.deliver_introduction(p_token_hash,p_id,p_items,true)
$$;

create function public.fm_decide_introduction(p_id uuid, p_topic text, p_accept boolean, p_review jsonb, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  i fm_private.agent_introductions%rowtype := fm_private.owned_introduction(p_id);
  u uuid := auth.uid();
  candidate record;
  answer_value text := 'declined';
  created uuid;
  item jsonb;
  context_id uuid;
  client_label text;
begin
  if i.id is null or i.phase not in ('ready','done') then return '{"error":"inactive"}'; end if;
  if p_version is null or p_version not in (1,2) then return '{"error":"invalid"}'; end if;
  select c.id,c.topic,c.basis,c.due_on,c.answer,c.observed_at,c.evidence,coalesce(c.statement,t.label) as label,
    coalesce(t.task_kind,case when c.kind = 'task' then 'auto' end) as task_kind,t.context_kind,t.structured into candidate
    from fm_private.introduction_items c left join fm_private.introduction_topics t using (topic)
    where c.introduction_id = p_id and coalesce(c.topic,c.id::text) = p_topic
      and (p_version = 2 or c.topic in (select topic from fm_private.introduction_items
        where introduction_id = p_id and topic is not null order by position limit 3));
  if not found or p_accept is null then return '{"error":"invalid"}'; end if;
  if p_review is not null and (not p_accept or candidate.task_kind is not null or jsonb_typeof(p_review) <> 'object'
    or p_review - array['confidence','kind','replacement','same','structured'] <> '{}'
    or (p_review ? 'confidence' and (jsonb_typeof(p_review->'confidence') <> 'number' or p_review->>'confidence' !~ '^(100|[1-9]?[0-9])$'))
    or (p_review ? 'same' and p_review->'same' <> 'true')
    or (candidate.topic is not null and (p_review ? 'structured'
      or (p_review ? 'kind' and p_review->>'kind' is distinct from candidate.context_kind and
        (candidate.context_kind = 'preference' or coalesce(p_review->>'kind','') not in ('work_style','project'))))))
    then return '{"error":"invalid"}'; end if;
  if candidate.answer <> 'pending' then
    if p_accept <> (candidate.answer <> 'declined') then return '{"error":"conflict"}'; end if;
    return fm_private.introduction_result(p_id,p_version);
  end if;
  if p_accept then
    perform fm_private.mcp_remaining(u, case when candidate.task_kind is null then 'context' else 'inbox' end);
    if i.review_until <= clock_timestamp() then
      delete from fm_private.agent_introductions where id = p_id;
      return '{"error":"inactive"}';
    end if;
    answer_value := 'exists';
    if candidate.task_kind is not null then
      if not exists (select from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and t.completed_at is null and fm_private.mcp_title_key(t.title) = fm_private.mcp_title_key(candidate.label)) then
        created := public.fm_create_open_task(jsonb_build_object('title',candidate.label,'kind',nullif(candidate.task_kind,'auto'),
          'source','mcp','due_at',(candidate.due_on + time '23:59') at time zone 'Asia/Tokyo'));
        answer_value := 'accepted';
      end if;
    elsif p_review->>'same' is distinct from 'true' then
      if candidate.topic is null then
        candidate.context_kind := p_review->>'kind';
        candidate.structured := nullif(p_review->'structured','null');
        if coalesce(candidate.context_kind,'') not in ('work_style','project','preference')
          or not fm_private.context_structured_ok(candidate.context_kind,candidate.structured)
          then return '{"error":"invalid"}'; end if;
      end if;
      item := jsonb_build_object('kind',coalesce(p_review->>'kind',candidate.context_kind),'statement',candidate.label,
        'basis',candidate.basis,'structured',candidate.structured,'observed_at',candidate.observed_at,
        'evidence',candidate.evidence,'confidence',coalesce((p_review->>'confidence')::smallint,0));
      if p_review->>'replacement' is not null then
        item := item || jsonb_build_object('replacement',p_review->'replacement');
      end if;
      if fm_private.context_match(u,item) is null and not exists (
        select from public.fm_memories m where m.user_id = u and m.kind = 'long' and m.confirmed_at is not null
          and m.superseded_at is null and m.superseded_by is null
          and (fm_private.mcp_title_key(m.body) = fm_private.mcp_title_key(candidate.label)
            or (m.context_kind in ('time','place') and m.context = candidate.structured->'context'))) then
        select left(client_name,40) into client_label from public.fm_mcp_grants where id = i.grant_id;
        context_id := fm_private.add_context_item(u,'introduction',client_label,item);
        if not item ? 'replacement' then perform public.fm_reply_context(context_id,true); end if;
        answer_value := 'accepted';
      end if;
    end if;
  end if;
  update fm_private.introduction_items set answer = answer_value, review_context_id = context_id where id = candidate.id;
  if not exists (select from fm_private.introduction_items where introduction_id = p_id and answer = 'pending') then
    update fm_private.agent_introductions set phase = 'done' where id = p_id;
  end if;
  return fm_private.introduction_result(p_id,p_version) || jsonb_strip_nulls(jsonb_build_object('created_task',created));
end $$;

create or replace function public.fm_decide_introduction(p_id uuid, p_topic text, p_accept boolean, p_review jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.fm_decide_introduction(p_id,p_topic,p_accept,p_review,1)
$$;

revoke all on function fm_private.introduction_result(uuid,integer), fm_private.deliver_introduction(text,uuid,jsonb,boolean),
  public.fm_begin_introduction(uuid,integer), public.fm_read_introduction(uuid,integer),
  public.fm_decide_introduction(uuid,text,boolean,jsonb,integer), public.fm_mcp_share_introduction_v2(text,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_begin_introduction(uuid,integer), public.fm_read_introduction(uuid,integer),
  public.fm_decide_introduction(uuid,text,boolean,jsonb,integer) to authenticated;
grant execute on function public.fm_mcp_share_introduction_v2(text,uuid,jsonb) to service_role;
commit;
