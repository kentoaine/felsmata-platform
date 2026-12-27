begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.task_notes_ok(items jsonb, max_length integer) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(items) = 'array' then
    jsonb_array_length(items) <= 3 and not exists (
      select from jsonb_array_elements(items) item
        where jsonb_typeof(item) <> 'string' or btrim(item #>> '{}') = ''
          or char_length(item #>> '{}') > max_length)
    else false end
$$;
revoke all on function fm_private.task_notes_ok(jsonb, integer) from public, anon;
grant execute on function fm_private.task_notes_ok(jsonb, integer) to authenticated;

alter table public.fm_tasks add column brief jsonb check (
  brief is null or (jsonb_typeof(brief) = 'object'
    and brief ?& array['statement','deliverable','assumptions']
    and brief - array['statement','deliverable','assumptions'] = '{}'
    and jsonb_typeof(brief->'statement') = 'string' and btrim(brief->>'statement') <> ''
    and char_length(brief->>'statement') <= 200
    and jsonb_typeof(brief->'deliverable') = 'string' and btrim(brief->>'deliverable') <> ''
    and char_length(brief->>'deliverable') <= 200
    and fm_private.task_notes_ok(brief->'assumptions', 200))
);

-- after_ids が null なら木の順に従い、空配列なら先行する行動は無い。
alter table public.fm_task_nodes
  add column after_ids uuid[] check (after_ids is null or (
    cardinality(after_ids) <= 39 and coalesce(array_ndims(after_ids), 1) = 1
    and array_position(after_ids, null) is null and id <> all(after_ids))),
  add column skippable boolean not null default false,
  add column needs text[] check (needs is null or fm_private.task_notes_ok(to_jsonb(needs), 120)),
  add constraint fm_task_nodes_action_details check (
    is_action or (after_ids is null and not skippable and needs is null));

commit;
