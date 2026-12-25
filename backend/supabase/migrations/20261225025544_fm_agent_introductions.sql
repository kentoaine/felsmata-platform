begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table fm_private.introduction_topics (
  topic text primary key,
  label text not null,
  task_kind text,
  context_kind text,
  structured jsonb,
  check ((task_kind is null) <> (context_kind is null)),
  check (context_kind is null or fm_private.context_structured_ok(context_kind, structured))
);
insert into fm_private.introduction_topics(topic, label, task_kind, context_kind, structured) values
  ('coursework', '授業課題に回答する', 'coursework', null, null),
  ('report', 'レポートを書く', 'auto', null, null),
  ('seminar', 'ゼミの発表資料を作る', 'auto', null, null),
  ('video_edit', 'YouTube動画を編集する', 'youtube', null, null),
  ('captions', 'YouTube動画の字幕だけ直す', 'youtube', null, null),
  ('social_draft', 'SNS投稿の下書きだけ作る', 'social_post', null, null),
  ('student', '学業に取り組んでいる', null, 'project', null),
  ('research', '研究に取り組んでいる', null, 'project', null),
  ('creator', '動画制作やSNS運用に携わっている', null, 'project', null),
  ('outline_first', '見出しを決めてから本文を書く', null, 'work_style', null),
  ('supplied_media', '支給素材の編集だけを担当する', null, 'work_style', null),
  ('small_steps', '作業を小さく分けて進めたい', null, 'work_style', null),
  ('morning', '朝の6時から12時に集中しやすい', null, 'preference',
    '{"contextKind":"time","context":{"startMinute":360,"endMinute":720,"weekdays":null,"stance":"suits","load":"heavy"}}'),
  ('evening', '夜の18時から22時に集中しやすい', null, 'preference',
    '{"contextKind":"time","context":{"startMinute":1080,"endMinute":1320,"weekdays":null,"stance":"suits","load":"heavy"}}');

create table fm_private.agent_introductions (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null unique references public.fm_mcp_grants(id) on delete cascade,
  phase text not null default 'waiting' check (phase in ('waiting','opened','ready','done','closed')),
  send_until timestamptz not null default clock_timestamp() + interval '15 minutes',
  review_until timestamptz,
  check (phase = 'closed' or (phase in ('ready','done')) = (review_until is not null))
);
create table fm_private.introduction_items (
  introduction_id uuid not null references fm_private.agent_introductions(id) on delete cascade,
  position smallint not null check (position between 1 and 3),
  topic text not null references fm_private.introduction_topics(topic),
  basis text not null check (basis in ('user_said','inferred')),
  due_on date check (due_on is null or basis = 'user_said'),
  answer text not null default 'pending' check (answer in ('pending','accepted','declined','exists')),
  primary key (introduction_id, topic),
  unique (introduction_id, position)
);
alter table fm_private.introduction_topics enable row level security;
alter table fm_private.agent_introductions enable row level security;
alter table fm_private.introduction_items enable row level security;
revoke all on fm_private.introduction_topics, fm_private.agent_introductions, fm_private.introduction_items
  from public, anon, authenticated, service_role;

create function fm_private.discard_introductions() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_mcp_grants' then
    delete from fm_private.agent_introductions where grant_id = old.id;
  else
    delete from fm_private.agent_introductions i using public.fm_mcp_grants g
      where i.grant_id = g.id and g.user_id = old.user_id;
  end if;
  return null;
end $$;
create trigger fm_discard_grant_introduction after update of revoked_at, scope, user_id on public.fm_mcp_grants
  for each row when (new.revoked_at is not null or old.scope <> new.scope or old.user_id <> new.user_id)
  execute function fm_private.discard_introductions();
create trigger fm_discard_consent_introductions after update of ai_consent_version, ai_consent_at on public.fm_profiles
  for each row when (new.ai_consent_version is distinct from 'ai-v2' or new.ai_consent_at is null)
  execute function fm_private.discard_introductions();
create trigger fm_discard_profile_introductions after delete on public.fm_profiles
  for each row execute function fm_private.discard_introductions();

create function fm_private.introduction_access(p_grant uuid, p_token_hash text, out allowed_grant uuid, out error jsonb)
language plpgsql security invoker set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype;
  u uuid;
begin
  error := '{"error":"inactive"}';
  if nullif(current_setting('request.method',true),'') <> 'POST' then return; end if;
  if p_token_hash is null then
    u := auth.uid();
    if p_grant is null or u is null or (auth.jwt()->>'is_anonymous')::boolean then return; end if;
  else
    g := fm_private.mcp_grant(p_token_hash);
    u := g.user_id;
    p_grant := g.id;
  end if;
  select * into g from public.fm_mcp_grants
    where id = p_grant and user_id = u and revoked_at is null for no key update;
  if not found then return; end if;
  if not fm_private.mcp_writes_context(g) then error := '{"error":"insufficient_scope"}'; return; end if;
  if fm_private.preparation_access(u,g.id) <> 'allowed' then return; end if;
  if p_token_hash is not null and not exists (select from fm_private.mcp_tokens
    where token_hash = p_token_hash and grant_id = g.id and kind = 'access' and expires_at > clock_timestamp())
    then return; end if;
  delete from fm_private.agent_introductions where grant_id = g.id and coalesce(review_until, send_until) <= clock_timestamp();
  allowed_grant := g.id;
  error := null;
exception when sqlstate '28000' then
  error := '{"error":"inactive"}';
end $$;

create function fm_private.owned_introduction(p_id uuid) returns fm_private.agent_introductions
language plpgsql security invoker set search_path = '' as $$
declare
  connection_id uuid;
begin
  select grant_id into connection_id from fm_private.agent_introductions where id = p_id;
  if not found or (fm_private.introduction_access(connection_id,null)).allowed_grant is null then return null; end if;
  return (select i from fm_private.agent_introductions i where i.id = p_id and i.grant_id = connection_id);
end $$;

create function fm_private.introduction_result(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'phase', i.phase, 'expires_at', coalesce(i.review_until,i.send_until),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'topic', c.topic, 'text', t.label, 'kind', case when t.task_kind is null then 'memory' else 'task' end,
      'basis', c.basis, 'due_on', c.due_on, 'answer', c.answer) order by c.position)
      from fm_private.introduction_items c join fm_private.introduction_topics t using (topic)
      where c.introduction_id = i.id), '[]'::jsonb))
  from fm_private.agent_introductions i where i.id = p_id and i.phase <> 'closed'
$$;

create function public.fm_begin_introduction(p_grant uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  session_id uuid;
begin
  select * into access from fm_private.introduction_access(p_grant,null);
  if access.error is not null then return access.error; end if;
  delete from fm_private.agent_introductions where grant_id = p_grant and phase in ('done','closed');
  select id into session_id from fm_private.agent_introductions where grant_id = p_grant;
  if not found then
    insert into fm_private.agent_introductions(grant_id) values (p_grant) returning id into session_id;
  end if;
  return fm_private.introduction_result(session_id);
end $$;

create function public.fm_read_introduction(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return coalesce(fm_private.introduction_result((fm_private.owned_introduction(p_id)).id), '{"error":"inactive"}');
end $$;

create function public.fm_close_introduction(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (fm_private.owned_introduction(p_id)).id is null then return '{"error":"inactive"}'; end if;
  delete from fm_private.introduction_items where introduction_id = p_id;
  update fm_private.agent_introductions set phase = 'closed' where id = p_id and phase <> 'closed';
  return '{"closed":true}';
end $$;

create function public.fm_mcp_get_introduction(p_token_hash text) returns jsonb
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
  return jsonb_build_object('id',i.id,'expires_at',i.send_until);
end $$;

create function public.fm_mcp_share_introduction(p_token_hash text, p_id uuid, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  i fm_private.agent_introductions%rowtype;
  item jsonb;
  topics text[] := '{}';
  task_kind text;
  previous jsonb;
begin
  select * into access from fm_private.introduction_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into i from fm_private.agent_introductions where id = p_id and grant_id = access.allowed_grant
    and phase in ('opened','ready','done') and send_until > clock_timestamp();
  if not found then return '{"error":"inactive"}'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then return '{"error":"invalid"}'; end if;
  if jsonb_array_length(p_items) not between 1 and 3 then return '{"error":"invalid"}'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' then return '{"error":"invalid"}'; end if;
    select t.task_kind into task_kind from fm_private.introduction_topics t where t.topic = item->>'topic';
    if not found or item - array['topic','basis','due_on'] <> '{}'
      or (item->>'basis' in ('user_said','inferred')) is not true or item->>'topic' = any(topics)
      or (item ? 'due_on' and (task_kind is null or item->>'basis' <> 'user_said'
        or jsonb_typeof(item->'due_on') <> 'string' or item->>'due_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or not pg_input_is_valid(item->>'due_on','date')))
      then return '{"error":"invalid"}'; end if;
    topics := array_append(topics,item->>'topic');
  end loop;
  if topics @> array['morning','evening'] then return '{"error":"invalid"}'; end if;
  if i.send_until <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  if i.phase = 'opened' then
    insert into fm_private.introduction_items(introduction_id,position,topic,basis,due_on)
      select p_id, n, value->>'topic', value->>'basis', (value->>'due_on')::date
      from jsonb_array_elements(p_items) with ordinality as x(value,n);
    update fm_private.agent_introductions set phase = 'ready', review_until = clock_timestamp() + interval '24 hours'
      where id = p_id;
  else
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('topic',topic,'basis',basis,'due_on',due_on)) order by position)
      into previous from fm_private.introduction_items where introduction_id = p_id;
    if previous is distinct from p_items then return '{"error":"conflict"}'; end if;
  end if;
  return jsonb_build_object('received',jsonb_array_length(p_items));
end $$;

create function public.fm_decide_introduction(p_id uuid, p_topic text, p_accept boolean) returns jsonb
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
  select c.basis, c.due_on, c.answer, t.label, t.task_kind, t.context_kind, t.structured into candidate
    from fm_private.introduction_items c join fm_private.introduction_topics t using (topic)
    where c.introduction_id = p_id and c.topic = p_topic;
  if not found or p_accept is null then return '{"error":"invalid"}'; end if;
  if candidate.answer <> 'pending' then
    if p_accept <> (candidate.answer <> 'declined') then return '{"error":"conflict"}'; end if;
    return fm_private.introduction_result(p_id);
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
    else
      item := jsonb_build_object('kind',candidate.context_kind,'statement',candidate.label,
        'basis',candidate.basis,'structured',candidate.structured);
      if fm_private.context_match(u,item) is null and not exists (select from public.fm_memories m
        where m.user_id = u and m.kind = 'long' and (fm_private.mcp_title_key(m.body) = fm_private.mcp_title_key(candidate.label)
          or (m.context_kind = 'time' and m.context = candidate.structured->'context'))) then
        select left(client_name,40) into client_label from public.fm_mcp_grants where id = i.grant_id;
        context_id := fm_private.add_context_item(u,'mcp',client_label,item);
        perform public.fm_reply_context(context_id,true);
        answer_value := 'accepted';
      end if;
    end if;
  end if;
  update fm_private.introduction_items set answer = answer_value where introduction_id = p_id and topic = p_topic;
  if not exists (select from fm_private.introduction_items where introduction_id = p_id and answer = 'pending') then
    update fm_private.agent_introductions set phase = 'done' where id = p_id;
  end if;
  return fm_private.introduction_result(p_id) || jsonb_strip_nulls(jsonb_build_object('created_task',created));
end $$;

revoke all on function fm_private.discard_introductions(), fm_private.introduction_access(uuid,text),
  fm_private.owned_introduction(uuid), fm_private.introduction_result(uuid),
  public.fm_begin_introduction(uuid), public.fm_read_introduction(uuid), public.fm_close_introduction(uuid),
  public.fm_decide_introduction(uuid,text,boolean), public.fm_mcp_get_introduction(text),
  public.fm_mcp_share_introduction(text,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fm_begin_introduction(uuid), public.fm_read_introduction(uuid),
  public.fm_close_introduction(uuid), public.fm_decide_introduction(uuid,text,boolean) to authenticated;
grant execute on function public.fm_mcp_get_introduction(text),
  public.fm_mcp_share_introduction(text,uuid,jsonb) to anon, authenticated;
commit;
