begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table fm_private.dialogue_questions (
  key text primary key,
  position smallint not null unique,
  ask text not null,
  hint text not null
);
insert into fm_private.dialogue_questions (key,position,ask,hint) values
  ('role',1,'この人は、ふだん何をしている人？','仕事・学業・役割。所属の固有名は書かない'),
  ('projects',2,'いま進めていることは？','進行中の仕事やプロジェクト'),
  ('tasks',3,'近いうちにやることと、締切は？','本人がやることになっている用件。本人が明言した締切だけ due_on に書く'),
  ('routine',4,'毎週きまっている予定は？','曜日と時間帯が分かる予定。例は「毎週月曜日の9時から10時に授業」'),
  ('rhythm',5,'集中しやすい時間帯や場所、進め方の好みは？','時間帯、場所の種類、進め方。例は「午前は集中しやすい」'),
  ('blockers',6,'後回しになりがちなのは、どんなこと？','つまずきやすい種類の作業'),
  ('tools',7,'よく使う道具は？','アプリやサービスの種類');

create table fm_private.dialogues (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null unique references public.fm_mcp_grants(id) on delete cascade,
  questions text[] not null check (cardinality(questions) between 1 and 5),
  current_turn smallint not null default 0 check (current_turn between 0 and cardinality(questions) + 1),
  expires_at timestamptz not null,
  last_digest bytea,
  last_receipt jsonb
);
create index fm_dialogue_expiry on fm_private.dialogues(expires_at);

create table fm_private.dialogue_items (
  id uuid primary key default gen_random_uuid(),
  dialogue_id uuid not null references fm_private.dialogues(id) on delete cascade,
  question text not null references fm_private.dialogue_questions(key),
  position smallint not null check (position between 1 and 3),
  unique (dialogue_id,question,position),
  statement text not null check (fm_private.mcp_material_ok(statement,120)),
  basis text not null check (basis in ('user_said','inferred')),
  evidence text check (evidence is null or fm_private.mcp_material_ok(evidence,160)),
  masked boolean not null,
  due_on date check (due_on is null or (question = 'tasks' and basis = 'user_said')),
  answer text not null default 'pending' check (answer in ('pending','accepted','declined','exists')),
  created_task uuid references public.fm_tasks(id) on delete set null,
  observed_at timestamptz not null default clock_timestamp()
);

alter table fm_private.dialogue_questions enable row level security;
alter table fm_private.dialogues enable row level security;
alter table fm_private.dialogue_items enable row level security;
revoke all on fm_private.dialogue_questions, fm_private.dialogues, fm_private.dialogue_items
  from public, anon, authenticated, service_role;

create function fm_private.discard_dialogues() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_mcp_grants' then
    delete from fm_private.dialogues where grant_id = old.id;
  else
    delete from fm_private.dialogues d using public.fm_mcp_grants g
      where d.grant_id = g.id and g.user_id = old.user_id;
  end if;
  return null;
end $$;
create trigger fm_discard_grant_dialogue after update of revoked_at, scope, user_id on public.fm_mcp_grants
  for each row when (new.revoked_at is not null or old.user_id <> new.user_id
    or (old.scope <> new.scope and not (old.scope = 'link_pending' and new.scope = 'schedule context' and new.link_client is not null)))
  execute function fm_private.discard_dialogues();
create trigger fm_discard_consent_dialogues after update of ai_consent_version, ai_consent_at on public.fm_profiles
  for each row when (new.ai_consent_version is distinct from 'ai-v2' or new.ai_consent_at is null)
  execute function fm_private.discard_dialogues();
create trigger fm_discard_profile_dialogues after delete on public.fm_profiles
  for each row execute function fm_private.discard_dialogues();

create or replace function public.fm_expire_action_reactions() returns void
language sql security definer set search_path = '' as $$
  delete from public.fm_action_reactions where at <= now() - interval '90 days';
  delete from fm_private.dialogues where expires_at <= now();
  delete from public.fm_mcp_grants where link_client is not null and scope = 'link_pending'
    and created_at <= now() - interval '15 minutes';
$$;

create function fm_private.dialogue_access(p_grant uuid, p_token_hash text, out allowed_grant uuid, out error jsonb)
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
  perform from public.fm_profiles where user_id = u and ai_consent_version = 'ai-v2' and ai_consent_at is not null for share;
  if not found then return; end if;
  if p_token_hash is not null and not exists (select from fm_private.mcp_tokens
    where token_hash = p_token_hash and grant_id = g.id and kind = 'access' and expires_at > clock_timestamp())
    then return; end if;
  allowed_grant := g.id;
  error := null;
exception when invalid_authorization_specification then
  error := '{"error":"inactive"}';
end $$;

create function fm_private.owned_dialogue(p_id uuid) returns fm_private.dialogues
language plpgsql security invoker set search_path = '' as $$
declare
  connection_id uuid;
begin
  select grant_id into connection_id from fm_private.dialogues where id = p_id;
  if not found or (fm_private.dialogue_access(connection_id,null)).allowed_grant is null then return null; end if;
  return (select d from fm_private.dialogues d where d.id = p_id and d.grant_id = connection_id and d.expires_at > clock_timestamp());
end $$;

create function fm_private.dialogue_result(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id',d.id,'expires_at',d.expires_at,'client',coalesce(g.link_client,'other'),'source_label',g.client_name,
    'phase',case when d.current_turn = 0 then 'waiting'
      when d.current_turn <= cardinality(d.questions) then 'talking'
      when exists (select from fm_private.dialogue_items where dialogue_id = d.id and answer = 'pending') then 'review'
      else 'done' end,
    'turns',coalesce((
      select jsonb_agg(jsonb_build_object(
        'question',q.key,'ask',q.ask,'state',case when t.n = d.current_turn then 'asked' else 'answered' end,
        'items',coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',a.id,'text',a.statement,'basis',a.basis,'evidence',a.evidence,'due_on',a.due_on,
            'answer',a.answer,'masked',a.masked,'created_task',a.created_task) order by a.position)
          from fm_private.dialogue_items a where a.dialogue_id = d.id and a.question = q.key
        ),'[]'::jsonb)) order by t.n)
      from unnest(d.questions) with ordinality t(key,n) join fm_private.dialogue_questions q using (key)
      where t.n <= d.current_turn
    ),'[]'::jsonb))
  from fm_private.dialogues d join public.fm_mcp_grants g on g.id = d.grant_id where d.id = p_id
$$;

create function public.fm_begin_introduction(p_grant uuid,p_questions text[],p_follow_up boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  ordered text[];
  session_id uuid;
begin
  select array_agg(key order by position) into ordered from fm_private.dialogue_questions where key = any(p_questions);
  if p_questions is null or cardinality(p_questions) not between 1 and 5 or p_follow_up is null
    or cardinality(ordered) is distinct from cardinality(p_questions) then return '{"error":"invalid"}'; end if;
  select * into access from fm_private.dialogue_access(p_grant,null);
  if access.error is not null then return access.error; end if;
  delete from fm_private.dialogues d where d.grant_id = p_grant and current_turn > cardinality(questions)
    and not exists (select from fm_private.dialogue_items where dialogue_id = d.id and answer = 'pending');
  select id into session_id from fm_private.dialogues where grant_id = p_grant;
  if not found then
    insert into fm_private.dialogues(grant_id,questions,expires_at)
      values (p_grant,ordered,clock_timestamp() + case when p_follow_up then interval '24 hours' else interval '30 minutes' end)
      returning id into session_id;
  end if;
  return fm_private.dialogue_result(session_id);
end $$;

create function fm_private.dialogue_question(p_key text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('key',key,'text',ask || '（' || hint || '）','limit',3)
    from fm_private.dialogue_questions where key = p_key
$$;

create function fm_private.next_dialogue_question(p_token_hash text) returns jsonb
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
  if d.current_turn > cardinality(d.questions) or d.expires_at <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  if d.current_turn = 0 then
    update fm_private.dialogues set current_turn = 1 where id = d.id returning * into d;
  end if;
  return jsonb_build_object('id',d.id,'expires_at',d.expires_at,
    'question',fm_private.dialogue_question(d.questions[d.current_turn]),
    'remaining',cardinality(d.questions) - d.current_turn + 1);
end $$;

create function public.fm_mcp_answer_introduction(
  p_token_hash text,p_id uuid,p_question text,p_items jsonb,p_dropped jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  access record;
  d fm_private.dialogues%rowtype;
  item jsonb;
  fingerprint bytea;
  received integer;
begin
  if p_token_hash is null then return '{"error":"inactive"}'; end if;
  select * into access from fm_private.dialogue_access(null,p_token_hash);
  if access.error is not null then return access.error; end if;
  select * into d from fm_private.dialogues where grant_id = access.allowed_grant and id = p_id;
  if not found or d.current_turn = 0 or d.expires_at <= clock_timestamp() then return '{"error":"inactive"}'; end if;
  fingerprint := extensions.digest(jsonb_build_array(p_question,p_items,p_dropped)::text,'sha256');
  if d.questions[d.current_turn-1] = p_question and d.last_digest = fingerprint then return d.last_receipt; end if;
  if d.current_turn > cardinality(d.questions) then return '{"error":"inactive"}'; end if;
  if d.questions[d.current_turn] is distinct from p_question then
    return jsonb_build_object('error','conflict','question',fm_private.dialogue_question(d.questions[d.current_turn]));
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_dropped) is distinct from 'object'
    or p_dropped - array['invalid','duplicate'] <> '{}'
    or not fm_private.context_minute_ok(p_dropped->'invalid',0,3)
    or not fm_private.context_minute_ok(p_dropped->'duplicate',0,3) then return '{"error":"invalid"}'; end if;
  received := jsonb_array_length(p_items);
  if received + (p_dropped->>'invalid')::int + (p_dropped->>'duplicate')::int > 3 then return '{"error":"invalid"}'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' or item - array['text','basis','evidence','due_on','masked'] <> '{}'
      or (item->>'basis' in ('user_said','inferred')) is not true
      or jsonb_typeof(item->'masked') is distinct from 'boolean'
      or jsonb_typeof(item->'text') is distinct from 'string' or not fm_private.mcp_material_ok(item->>'text',120)
      or (item ? 'evidence' and (jsonb_typeof(item->'evidence') <> 'string' or not fm_private.mcp_material_ok(item->>'evidence',160)))
      or (item ? 'due_on' and (p_question <> 'tasks' or item->>'basis' <> 'user_said'
        or (item->>'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') is not true
        or not pg_input_is_valid(item->>'due_on','date'))) then return '{"error":"invalid"}'; end if;
  end loop;
  insert into fm_private.dialogue_items(dialogue_id,question,position,statement,basis,evidence,due_on,masked)
    select d.id,p_question,n,value->>'text',value->>'basis',value->>'evidence',(value->>'due_on')::date,(value->>'masked')::boolean
      from jsonb_array_elements(p_items) with ordinality x(value,n);
  update fm_private.dialogues set current_turn = current_turn + 1,
    expires_at = case when current_turn = cardinality(questions) then clock_timestamp() + interval '24 hours' else expires_at end,
    last_digest = fingerprint, last_receipt = jsonb_build_object('received',received,'dropped',p_dropped,
      'next',fm_private.dialogue_question(questions[current_turn+1]),'remaining',cardinality(questions) - current_turn)
    where id = d.id returning * into d;
  return d.last_receipt;
end $$;

create function fm_private.dialogue_mask_ok(original text, proposed text) returns boolean
language plpgsql immutable strict set search_path = '' as $$
declare
  parts text[] := string_to_array(proposed,'＊＊＊');
  total integer := cardinality(parts);
  rest text;
  pos integer;
begin
  if proposed = original then return true; end if;
  if total < 2 or not starts_with(original,parts[1]) or right(original,length(parts[total])) <> parts[total] then return false; end if;
  rest := substr(original,length(parts[1])+1);
  for i in 2..total-1 loop
    if length(rest) = 0 then return false; end if;
    pos := strpos(substr(rest,2),parts[i]);
    if pos = 0 then return false; end if;
    rest := substr(rest,1+pos+length(parts[i]));
  end loop;
  return length(rest) > length(parts[total]);
end $$;

create function fm_private.dialogue_condition(u uuid, candidate fm_private.dialogue_items, shape jsonb) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  condition_kind text := case candidate.question when 'routine' then 'routine' when 'rhythm' then 'preference' end;
  data jsonb := case when condition_kind = 'routine' then shape else shape->'context' end;
  label text;
  days text;
  context_id uuid;
begin
  if condition_kind is null or not fm_private.context_structured_ok(condition_kind,shape) or shape ? 'blocksCalls' or data ? 'name' then
    return 'invalid';
  end if;
  if exists (select from public.fm_context_items c where c.user_id = u and c.superseded_at is null
      and c.status = 'accepted' and c.kind = condition_kind and c.structured = shape)
    or exists (select from public.fm_memories m where m.user_id = u and m.kind = 'long' and m.confirmed_at is not null
      and m.superseded_at is null and m.superseded_by is null and m.context_kind = shape->>'contextKind' and m.context = data)
    then return 'exists'; end if;
  if shape->>'contextKind' = 'place' then
    label := case data->>'place' when 'home' then '自宅' when 'work' then '学校・職場' when 'away' then '出先' else 'その他の場所' end;
  else
    select string_agg(substr('日月火水木金土',day::integer,1),'・' order by day::integer) || '曜 '
      into days from jsonb_array_elements_text(nullif(data->'weekdays','null')) d(day);
    label := coalesce(days,'') || to_char(make_interval(mins => (data->>'startMinute')::int),'HH24:MI')
      || '〜' || to_char(make_interval(mins => (data->>'endMinute')::int),'HH24:MI');
  end if;
  if condition_kind = 'routine' then
    label := label || ' の予定';
  else
    label := label || case data->>'load' when 'heavy' then 'は重い作業' when 'light' then 'は軽い作業' else 'は作業' end
      || case data->>'stance' when 'avoid' then 'を避けたい' else 'が進みやすい' end;
  end if;
  context_id := fm_private.add_context_item(u,'introduction','AI',jsonb_build_object(
    'kind',condition_kind,'statement',label,'structured',shape,'basis',candidate.basis,'observed_at',candidate.observed_at));
  perform public.fm_reply_context(context_id,true);
  return 'accepted';
end $$;

create function public.fm_decide_introduction(p_id uuid,p_item uuid,p_accept boolean,p_text text,p_condition jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d fm_private.dialogues%rowtype := fm_private.owned_dialogue(p_id);
  candidate fm_private.dialogue_items%rowtype;
  u uuid := auth.uid();
  final_text text;
  decision text := 'declined';
  created uuid;
begin
  if d.id is null then return '{"error":"inactive"}'; end if;
  select * into candidate from fm_private.dialogue_items where dialogue_id = p_id and id = p_item;
  if not found or p_accept is null or (p_condition is not null and not p_accept) then return '{"error":"invalid"}'; end if;
  final_text := coalesce(p_text,candidate.statement);
  if not fm_private.mcp_material_ok(final_text,120) or not fm_private.dialogue_mask_ok(candidate.statement,final_text) then
    return '{"error":"invalid"}';
  end if;
  if candidate.answer <> 'pending' then
    if p_accept = (candidate.answer = 'declined') or final_text <> candidate.statement then return '{"error":"conflict"}'; end if;
    return fm_private.dialogue_result(p_id);
  end if;
  if p_accept then
    decision := 'accepted';
    if candidate.question = 'tasks' or p_condition is not null then
      perform fm_private.mcp_remaining(u,case when candidate.question = 'tasks' then 'inbox' else 'context' end);
      if d.expires_at <= clock_timestamp() then
        delete from fm_private.dialogues where id = d.id;
        return '{"error":"inactive"}';
      end if;
    end if;
    if p_condition is not null then
      decision := fm_private.dialogue_condition(u,candidate,p_condition);
      if decision = 'invalid' then return '{"error":"invalid"}'; end if;
    elsif candidate.question = 'tasks' then
      if exists (select from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and t.completed_at is null and fm_private.mcp_title_key(t.title) = fm_private.mcp_title_key(final_text)) then
        decision := 'exists';
      else
        created := public.fm_create_open_task(jsonb_build_object('title',final_text,'source','mcp',
          'due_at',(candidate.due_on + time '23:59') at time zone 'Asia/Tokyo'));
      end if;
    end if;
  end if;
  update fm_private.dialogue_items set answer = decision, created_task = created, statement = final_text,
    masked = masked or final_text <> candidate.statement where id = p_item;
  return fm_private.dialogue_result(p_id);
end $$;

alter function public.fm_read_introduction(uuid) set schema fm_private;
alter function public.fm_close_introduction(uuid) set schema fm_private;
alter function public.fm_mcp_get_introduction(text) set schema fm_private;

create function public.fm_read_introduction(p_id uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(fm_private.dialogue_result((fm_private.owned_dialogue(p_id)).id),
    fm_private.fm_read_introduction(p_id))
$$;

create function public.fm_close_introduction(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (fm_private.owned_dialogue(p_id)).id is null then return fm_private.fm_close_introduction(p_id); end if;
  delete from fm_private.dialogues where id = p_id;
  return '{"closed":true}';
end $$;

create function public.fm_mcp_get_introduction(p_token_hash text) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(fm_private.next_dialogue_question(p_token_hash),fm_private.fm_mcp_get_introduction(p_token_hash))
$$;

revoke all on function fm_private.discard_dialogues(), fm_private.dialogue_access(uuid,text), fm_private.owned_dialogue(uuid),
  fm_private.dialogue_result(uuid), fm_private.dialogue_question(text), fm_private.next_dialogue_question(text),
  fm_private.dialogue_mask_ok(text,text), fm_private.dialogue_condition(uuid,fm_private.dialogue_items,jsonb),
  fm_private.fm_read_introduction(uuid), fm_private.fm_close_introduction(uuid), fm_private.fm_mcp_get_introduction(text),
  public.fm_begin_introduction(uuid,text[],boolean), public.fm_read_introduction(uuid),
  public.fm_decide_introduction(uuid,uuid,boolean,text,jsonb), public.fm_close_introduction(uuid),
  public.fm_mcp_get_introduction(text), public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_begin_introduction(uuid,text[],boolean), public.fm_read_introduction(uuid),
  public.fm_decide_introduction(uuid,uuid,boolean,text,jsonb), public.fm_close_introduction(uuid) to authenticated;
grant execute on function public.fm_mcp_get_introduction(text) to anon, authenticated;
grant execute on function public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb) to service_role;
commit;
