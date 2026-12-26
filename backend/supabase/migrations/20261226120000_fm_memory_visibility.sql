begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter policy fm_memories_active on public.fm_memories
  using (confirmed_at is not null and superseded_at is null and superseded_by is null);

create or replace function public.fm_use_memories(p_ids uuid[]) returns void
language sql security invoker set search_path = '' as $$
  update public.fm_memories set last_used_at = clock_timestamp()
  where user_id = (select auth.uid()) and id = any(p_ids)
    and confirmed_at is not null and superseded_at is null and superseded_by is null
    and (last_used_at is null or last_used_at <= statement_timestamp() - interval '24 hours')
    and (kind = 'long' or expires_at > now())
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
  if not found or (p_accept and item.expires_at <= now()) then return null; end if;
  if p_accept and item.status <> 'accepted' then
    previous_id := (item.replacement->>'id')::uuid;
    previous_body := item.replacement->>'before';
    item.structured := coalesce(nullif(p_structured, 'null'), item.structured);
    item.expires_at := fm_private.context_expires_at(item.kind, item.structured);
    if item.expires_at <= now() then return null; end if;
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
        expires_at = item.expires_at
      where id = item.id returning * into item;
  elsif not p_accept and item.status <> 'rejected' then
    if item.status = 'accepted' and item.replacement->>'target' = 'memory' then
      update public.fm_memories set superseded_at = null, superseded_by = null
        where user_id = item.user_id and id = (item.replacement->>'id')::uuid
          and superseded_by is not null and (item.memory_id is null or superseded_by = item.memory_id);
    end if;
    delete from public.fm_memories where id = item.memory_id and user_id = item.user_id and superseded_at is null;
    update public.fm_context_items set status = 'rejected', evidence = null where id = item.id returning * into item;
  end if;
  return to_jsonb(item);
end $$;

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
        and (c.expires_at is null or c.expires_at > now())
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
