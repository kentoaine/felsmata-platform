begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 就寝・起床の時刻を表す「睡眠時間」だけは通し、ほかの健康の語と連絡先は mcp_material_ok と同じく残さない。
create function fm_private.context_text_ok(p_text text, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select fm_private.mcp_material_ok(replace(p_text, '睡眠時間', '就寝時間'), p_max)
$$;

create function fm_private.context_minute_ok(p jsonb, p_min int, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) = 'number' then p::numeric between p_min and p_max and p::numeric % 1 = 0 else false end
$$;

create function fm_private.context_weekdays_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) = 'array' then
    (select count(*) between 1 and 7 and count(*) = count(distinct day)
       and coalesce(bool_and(day in ('1', '2', '3', '4', '5', '6', '7')), false) from jsonb_array_elements(p) d(day))
  else false end
$$;

create function fm_private.context_instant_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'string'
    and p #>> '{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[-+][0-9]{2}:[0-9]{2})$'
$$;

-- fm_memories.context に入れる形。place / time の項目は api の memoryContext と同じにする。
create function fm_private.context_preference_ok(p_kind text, p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p->>'stance' in ('suits', 'avoid') and p->>'load' in ('heavy', 'light', 'any') and case p_kind
    when 'time' then p - array['startMinute', 'endMinute', 'weekdays', 'stance', 'load'] = '{}'
      and fm_private.context_minute_ok(p->'startMinute', 0, 1439) and fm_private.context_minute_ok(p->'endMinute', 1, 1440)
      and p->'startMinute' <> p->'endMinute' and (p->'weekdays' = 'null' or fm_private.context_weekdays_ok(p->'weekdays'))
    when 'place' then p - array['place', 'name', 'stance', 'load'] = '{}' and p->>'place' in ('home', 'work', 'away', 'other')
      and (not p ? 'name' or (fm_private.mcp_material_ok(p->>'name', 20)
        and p->>'name' !~ '[0-9]+[.,．][0-9]+|[0-9]+(-[0-9]+)+|丁目|番地'))
    else false end, false)
$$;

create function fm_private.context_structured_ok(p_kind text, p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(case
    when p is null then p_kind <> 'preference'
    when jsonb_typeof(p) <> 'object' then false
    when p_kind = 'routine' then p - array['weekdays', 'startMinute', 'endMinute', 'blocksCalls'] = '{}'
      and fm_private.context_weekdays_ok(p->'weekdays')
      and fm_private.context_minute_ok(p->'startMinute', 0, 1439) and fm_private.context_minute_ok(p->'endMinute', 0, 1439)
      and p->'startMinute' <> p->'endMinute' and (not p ? 'blocksCalls' or jsonb_typeof(p->'blocksCalls') = 'boolean')
    when p_kind = 'commitment' then p - array['start', 'end'] = '{}' and fm_private.context_instant_ok(p->'start')
      and (p->'end' = 'null' or fm_private.context_instant_ok(p->'end'))
    when p_kind = 'preference' then p - array['contextKind', 'context'] = '{}' and jsonb_typeof(p->'context') = 'object'
      and fm_private.context_preference_ok(p->>'contextKind', p->'context')
    else false end, false)
$$;

-- AI や貼り付けから受け取った暮らし・予定・進め方の候補。本人が受理するまで計画と通話は読まない。
create table public.fm_context_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('routine', 'commitment', 'preference', 'work_style', 'project')),
  statement text not null check (fm_private.context_text_ok(statement, 200)),
  basis text not null check (basis in ('user_said', 'inferred')),
  evidence text check (evidence is null or fm_private.context_text_ok(evidence, 200)),
  source text not null check (source in ('mcp', 'paste', 'share')),
  source_label text check (char_length(source_label) between 1 and 40),
  structured jsonb,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  memory_id uuid references public.fm_memories(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check (fm_private.context_structured_ok(kind, structured)),
  constraint fm_context_items_accepted check (
    status <> 'accepted' or structured is not null or kind in ('work_style', 'project'))
);
create index fm_context_items_owner on public.fm_context_items(user_id, status, created_at desc);
create index fm_context_items_memory on public.fm_context_items(memory_id) where memory_id is not null;
alter table public.fm_context_items enable row level security;
revoke all on public.fm_context_items from public, anon, authenticated;
grant select on public.fm_context_items to authenticated;
create policy fm_context_items_own on public.fm_context_items for select to authenticated
  using (user_id = (select auth.uid()));

-- 却下した候補の参照も残し、同じ用件を戻さない。
create table fm_private.mcp_context_refs (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  reference_hash text not null check (reference_hash ~ '^[0-9a-f]{64}$'),
  item_id uuid not null references public.fm_context_items(id) on delete cascade,
  primary key (user_id, client_id, reference_hash)
);
create index mcp_context_refs_item on fm_private.mcp_context_refs(item_id);
alter table fm_private.mcp_context_refs enable row level security;
revoke all on fm_private.mcp_context_refs from public, anon, authenticated;

-- 一度きりの予定は終わったら出さない。終わりが分からないときは開始の2時間後とする。
create function fm_private.context_expires_at(p_kind text, p_structured jsonb) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare
  starts timestamptz := p_structured->>'start';
  ends timestamptz := p_structured->>'end';
begin
  if p_kind is distinct from 'commitment' then return null; end if;
  if ends <= starts then raise invalid_parameter_value; end if;
  return coalesce(ends, starts + interval '2 hours');
end
$$;

create function fm_private.context_match(u uuid, item jsonb) returns uuid
language sql stable set search_path = '' as $$
  select c.id from public.fm_context_items c
    where c.user_id = u and c.kind = item->>'kind'
      and fm_private.mcp_title_key(c.statement) = fm_private.mcp_title_key(item->>'statement')
      and (c.kind <> 'commitment' or c.structured->>'start' is not distinct from item#>>'{structured,start}')
    order by c.created_at, c.id limit 1
$$;

create function fm_private.add_context_item(u uuid, p_source text, p_label text, item jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  structured jsonb := nullif(item->'structured', 'null');
  expires timestamptz := fm_private.context_expires_at(item->>'kind', structured);
  added uuid;
begin
  if expires <= now() then raise invalid_parameter_value; end if;
  insert into public.fm_context_items(id, user_id, kind, statement, basis, evidence, source, source_label, structured, expires_at)
    values (coalesce((item->>'id')::uuid, gen_random_uuid()), u, item->>'kind', item->>'statement', item->>'basis',
      case when fm_private.context_text_ok(item->>'evidence', 200) then item->>'evidence' end,
      p_source, p_label, structured, expires)
    returning id into added;
  return added;
end
$$;

create function public.fm_mcp_share_context(p_token_hash text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  available int;
  item jsonb;
  ref text;
  held uuid;
  outcome text;
  results jsonb := '[]';
begin
  if not fm_private.mcp_writes_context(g) then return '{"error":"insufficient_scope"}'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20
    then raise invalid_parameter_value; end if;
  available := fm_private.mcp_remaining(g.user_id, 'context');
  for item in select value from jsonb_array_elements(p_items) loop
    begin
      if jsonb_typeof(item) <> 'object' then raise invalid_parameter_value; end if;
      ref := item->>'reference_hash';
      select r.item_id into held from fm_private.mcp_context_refs r
        where r.user_id = g.user_id and r.client_id = g.client_id and r.reference_hash = ref;
      held := coalesce(held, fm_private.context_match(g.user_id, item));
      if held is not null then
        outcome := 'duplicate';
      elsif available = 0 then
        results := results || '{"status":"limit"}';
        continue;
      else
        held := fm_private.add_context_item(g.user_id, 'mcp', left(g.client_name, 40), item - 'id');
        insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'context');
        outcome := 'created';
        available := available - 1;
      end if;
      if ref is not null then
        insert into fm_private.mcp_context_refs(user_id, client_id, reference_hash, item_id)
          values (g.user_id, g.client_id, ref, held) on conflict do nothing;
      end if;
      results := results || jsonb_build_object('status', outcome);
    exception when data_exception or integrity_constraint_violation then
      results := results || '{"status":"invalid"}';
    end;
  end loop;
  return results;
end
$$;

-- 今と同じ返事は何もしない。受理で写した記憶だけを、取り消しで消す。
create function public.fm_reply_context(p_id uuid, p_accept boolean, p_structured jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item public.fm_context_items%rowtype;
  way text;
begin
  select * into item from public.fm_context_items where id = p_id and user_id = auth.uid() for update;
  if not found then return null; end if;
  if p_accept and item.status <> 'accepted' then
    item.structured := coalesce(nullif(p_structured, 'null'), item.structured);
    update public.fm_context_items set status = 'accepted', structured = item.structured,
        expires_at = fm_private.context_expires_at(item.kind, item.structured)
      where id = item.id returning * into item;
    way := case item.kind when 'preference' then item.structured->>'contextKind' when 'work_style' then 'way' when 'project' then 'fact' end;
    if way is not null and not exists (select from public.fm_memories m where m.user_id = item.user_id and m.kind = 'long'
        and m.context_kind = way and m.context is not distinct from item.structured->'context'
        and fm_private.mcp_title_key(m.body) = fm_private.mcp_title_key(item.statement)) then
      insert into public.fm_memories(user_id, kind, body, context_kind, context)
        values (item.user_id, 'long', item.statement, way, item.structured->'context') returning id into item.memory_id;
      update public.fm_context_items set memory_id = item.memory_id where id = item.id;
    end if;
  elsif not p_accept and item.status <> 'rejected' then
    delete from public.fm_memories where id = item.memory_id and user_id = item.user_id;
    update public.fm_context_items set status = 'rejected', evidence = null where id = item.id returning * into item;
  end if;
  return to_jsonb(item);
end
$$;

-- 受理で写した記憶を本人が消したら、候補も取り消したものとして扱う。
create function fm_private.withdraw_context_item() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_context_items set status = 'rejected', evidence = null where memory_id = old.id;
  return old;
end
$$;
create trigger fm_withdraw_context_item before delete on public.fm_memories
  for each row execute function fm_private.withdraw_context_item();

-- 計画に効くのにまだ分からないこと。確認待ちの候補で答えが届いているものは、分かっていることに数える。
create function public.fm_mcp_context_gaps(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return (
    with tasks as (
      select t.title, t.due_at, t.created_at, t.quantity is null and t.estimate_source is distinct from 'stated' unsized
      from public.fm_tasks t where t.user_id = u and t.status = 'open' and t.completed_at is null
        and fm_private.mcp_material_ok(t.title, 120)
    ), known as (
      select case c.kind when 'preference' then c.structured->>'contextKind' when 'work_style' then 'way' else c.kind end topic, c.structured
      from public.fm_context_items c where c.user_id = u and c.status <> 'rejected'
      union all
      select case m.context_kind when 'fact' then 'project' else m.context_kind end, null
      from public.fm_memories m where m.user_id = u and m.kind = 'long' and m.context_kind is not null
    )
    select jsonb_build_object(
      'undated', array(select title from tasks where due_at is null order by created_at desc, title limit 3),
      'unsized', array(select title from tasks where due_at is not null and unsized order by due_at, title limit 3),
      'known', jsonb_build_object(
        'evening', exists (select from known where topic = 'routine' and (structured is null
          or case when (structured->>'startMinute')::int < (structured->>'endMinute')::int
            then (structured->>'startMinute')::int < 1320 and (structured->>'endMinute')::int > 1020
            else (structured->>'startMinute')::int < 1320 or (structured->>'endMinute')::int > 1020 end)),
        'time', exists (select from known where topic = 'time'), 'place', exists (select from known where topic = 'place'),
        'way', exists (select from known where topic = 'way'), 'project', exists (select from known where topic = 'project')))
  );
end
$$;

revoke all on function fm_private.context_text_ok(text, int), fm_private.context_minute_ok(jsonb, int, int),
  fm_private.context_weekdays_ok(jsonb), fm_private.context_instant_ok(jsonb), fm_private.context_preference_ok(text, jsonb),
  fm_private.context_structured_ok(text, jsonb), fm_private.context_expires_at(text, jsonb), fm_private.context_match(uuid, jsonb),
  fm_private.add_context_item(uuid, text, text, jsonb), fm_private.withdraw_context_item(), public.fm_mcp_share_context(text, jsonb),
  public.fm_reply_context(uuid, boolean, jsonb), public.fm_mcp_context_gaps(text) from public, anon, authenticated;
grant execute on function public.fm_mcp_share_context(text, jsonb), public.fm_mcp_context_gaps(text) to anon, authenticated;
grant execute on function public.fm_reply_context(uuid, boolean, jsonb) to authenticated;
commit;
