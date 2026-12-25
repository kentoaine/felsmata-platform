begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_memories add column observed_at timestamptz;
update public.fm_memories set observed_at = created_at;
alter table public.fm_memories alter column observed_at set default now(), alter column observed_at set not null;

alter table public.fm_context_items
  drop constraint fm_context_items_source_check,
  add check (source in ('mcp', 'paste', 'share', 'manual', 'call', 'introduction', 'answer')),
  add column observed_at timestamptz,
  add column confidence smallint not null default 0 check (confidence between 0 and 100),
  add column replacement jsonb,
  add column superseded_at timestamptz;

update public.fm_context_items set observed_at = created_at;
alter table public.fm_context_items alter column observed_at set default now(), alter column observed_at set not null;

create index fm_context_previous on public.fm_context_items(user_id, (replacement->>'id')) where replacement is not null;
create policy fm_context_active on public.fm_context_items as restrictive for select to authenticated
  using (superseded_at is null);

create function fm_private.retire_context() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_context_items set status = 'rejected', evidence = null, superseded_at = new.superseded_at
    where user_id = new.user_id and memory_id = new.id;
  return null;
end $$;

revoke all on function fm_private.retire_context() from public, anon, authenticated, service_role;
create trigger fm_retire_context after update of superseded_at on public.fm_memories
  for each row when (old.superseded_at is null and new.superseded_at is not null) execute function fm_private.retire_context();

create or replace function fm_private.context_match(u uuid, item jsonb) returns uuid
language sql stable set search_path = '' as $$
  select c.id from public.fm_context_items c
    where c.user_id = u and c.superseded_at is null and c.kind = item->>'kind'
      and fm_private.mcp_title_key(c.statement) = fm_private.mcp_title_key(item->>'statement')
      and (not (item ? 'replacement') or c.structured is not distinct from nullif(item->'structured','null'))
      and (c.kind <> 'commitment' or c.structured->>'start' is not distinct from item#>>'{structured,start}')
    order by c.created_at, c.id limit 1
$$;

create or replace function fm_private.add_context_item(u uuid, p_source text, p_label text, item jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  structured jsonb := nullif(item->'structured', 'null');
  expires timestamptz := fm_private.context_expires_at(item->>'kind', structured);
  added uuid;
  previous jsonb := nullif(item->'replacement', 'null');
  previous_id uuid := (previous->>'id')::uuid;
begin
  if expires <= now() then raise invalid_parameter_value; end if;
  if previous is not null then
    if previous_id is null or coalesce(previous->>'relation','') not in ('refines','contradicts')
      or previous - array['target','id','before','relation'] <> '{}' then raise invalid_parameter_value; end if;
    if item->>'kind' in ('routine','commitment') then
      if previous->>'target' is distinct from 'context' or not exists (
        select from public.fm_context_items where user_id = u and id = previous_id and kind = item->>'kind'
          and status = 'accepted' and superseded_at is null and statement = previous->>'before'
      ) then raise invalid_parameter_value; end if;
    elsif previous->>'target' is distinct from 'memory' or not exists (
      select from public.fm_memories where user_id = u and id = previous_id and kind = 'long'
        and confirmed_at is not null and superseded_at is null and superseded_by is null and body = previous->>'before'
    ) then raise invalid_parameter_value;
    end if;
  end if;
  insert into public.fm_context_items(id, user_id, kind, statement, basis, evidence, source, source_label, structured, expires_at, confidence, replacement, observed_at)
    values (coalesce((item->>'id')::uuid, gen_random_uuid()), u, item->>'kind', item->>'statement', item->>'basis',
      case when fm_private.context_text_ok(item->>'evidence', 200) then item->>'evidence' end,
      p_source, p_label, structured, expires, coalesce((item->>'confidence')::smallint, 0), previous,
      coalesce((item->>'observed_at')::timestamptz, now()))
    returning id into added;
  return added;
end
$$;

create or replace function public.fm_reply_context(p_id uuid, p_accept boolean, p_structured jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item public.fm_context_items%rowtype;
  way text;
  previous_id uuid;
  previous_body text;
  saved_id uuid;
begin
  select * into item from public.fm_context_items where id = p_id and user_id = auth.uid() and superseded_at is null for update;
  if not found then return null; end if;
  if p_accept and item.status <> 'accepted' then
    previous_id := (item.replacement->>'id')::uuid;
    previous_body := item.replacement->>'before';
    item.structured := coalesce(nullif(p_structured, 'null'), item.structured);
    way := case item.kind when 'preference' then item.structured->>'contextKind' when 'work_style' then 'way' when 'project' then 'fact' end;
    if previous_id is not null then
      if way is null then
        update public.fm_context_items set status = 'rejected', evidence = null, superseded_at = now()
          where id = previous_id and user_id = item.user_id and statement = previous_body and kind = item.kind
            and status = 'accepted' and superseded_at is null;
      else
        perform 1 from public.fm_memories where id = previous_id and user_id = item.user_id and kind = 'long'
          and body = previous_body and confirmed_at is not null and superseded_at is null and superseded_by is null for update;
      end if;
      if not found then raise sqlstate 'PT409' using message = 'memory changed'; end if;
    end if;
    if way is not null then
      select m.id into saved_id from public.fm_memories m where m.user_id = item.user_id and m.kind = 'long'
        and m.id is distinct from previous_id and m.superseded_at is null and m.superseded_by is null and m.confirmed_at is not null
        and coalesce(m.context_kind,'fact') = way and m.context is not distinct from item.structured->'context'
        and fm_private.mcp_title_key(m.body) = fm_private.mcp_title_key(item.statement) limit 1;
      if not found then
        insert into public.fm_memories(user_id, kind, body, context_kind, context, source, basis, confidence, confirmed_at, observed_at)
          values (item.user_id, 'long', item.statement, way, item.structured->'context', item.source,
            case item.basis when 'user_said' then 'said' else 'inferred' end, item.confidence, now(), item.observed_at) returning id into saved_id;
        item.memory_id := saved_id;
      end if;
      if previous_id is not null then
        update public.fm_memories set superseded_at = now(), superseded_by = saved_id
          where id = previous_id and user_id = item.user_id;
      end if;
    end if;
    update public.fm_context_items set status = 'accepted', structured = item.structured, memory_id = item.memory_id,
        expires_at = fm_private.context_expires_at(item.kind, item.structured)
      where id = item.id returning * into item;
  elsif not p_accept and item.status <> 'rejected' then
    delete from public.fm_memories where id = item.memory_id and user_id = item.user_id and superseded_at is null;
    update public.fm_context_items set status = 'rejected', evidence = null where id = item.id returning * into item;
  end if;
  return to_jsonb(item);
end $$;

create or replace function public.fm_save_ingestion(p_capture_id uuid, p_source text, p_tasks jsonb, p_items jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  item jsonb;
begin
  if u is null or p_source not in ('paste', 'share', 'manual', 'answer', 'call') then raise invalid_parameter_value; end if;
  insert into public.fm_captures(user_id, capture_id) values (u, p_capture_id) on conflict do nothing;
  if not found then return false; end if;

  perform fm_private.mcp_remaining(u, 'inbox');
  for item in select value from jsonb_array_elements(p_tasks) loop
    begin
      if not fm_private.mcp_text_ok(item->>'title', 120) then raise invalid_parameter_value; end if;
      continue when fm_private.mcp_title_match(u, item->>'title', null) is not null;
      insert into public.fm_tasks(id, user_id, title, due_at, status, source)
        values ((item->>'id')::uuid, u, item->>'title', (item->>'due_at')::timestamptz, 'inbox', 'import');
      insert into public.fm_task_origins(task_id, kind, label, excerpt)
        values ((item->>'id')::uuid, 'other', case p_source when 'paste' then '貼り付けた文章' when 'share' then '共有した文章'
            when 'call' then '通話' when 'answer' then '質問への回答' else 'プロフィール' end,
          case when fm_private.mcp_material_ok(item->>'evidence', 300) then item->>'evidence' end);
    exception when data_exception or check_violation then null;
    end;
  end loop;

  perform fm_private.mcp_remaining(u, 'context');
  for item in select value from jsonb_array_elements(p_items) loop
    begin
      continue when fm_private.context_match(u, item) is not null;
      perform fm_private.add_context_item(u, p_source, null, item);
    exception when data_exception or check_violation then null;
    end;
  end loop;
  return true;
end
$$;

create or replace function public.fm_mcp_context_gaps(p_token_hash text) returns jsonb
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
      from public.fm_context_items c where c.user_id = u and c.status <> 'rejected' and c.superseded_at is null
      union all
      select case m.context_kind when 'fact' then 'project' else m.context_kind end, null
      from public.fm_memories m where m.user_id = u and m.kind = 'long' and m.context_kind is not null
        and m.superseded_at is null and m.superseded_by is null and m.confirmed_at is not null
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

commit;
