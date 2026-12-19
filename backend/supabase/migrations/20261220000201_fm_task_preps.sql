begin;

create function fm_private.mcp_prep_links_ok(p_links jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_links) is distinct from 'array' then false
    when jsonb_array_length(p_links) > 5 then false
    else not exists (select from jsonb_array_elements(p_links) link where
      case when jsonb_typeof(link) <> 'object' then true else
        link - array['title','url'] <> '{}' or jsonb_typeof(link->'title') is distinct from 'string'
        or jsonb_typeof(link->'url') is distinct from 'string'
        or not fm_private.mcp_material_ok(link->>'title', 80) or not fm_private.mcp_url_ok(link->>'url')
      end)
  end
$$;

create table public.fm_task_preps (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  node_id uuid,
  summary text not null check (fm_private.mcp_material_ok(summary, 1200)),
  links jsonb not null check (fm_private.mcp_prep_links_ok(links)),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (task_id, node_id) references public.fm_task_nodes(task_id, id) on delete cascade,
  unique nulls not distinct (task_id, node_id)
);
alter table public.fm_task_preps enable row level security;
revoke all on public.fm_task_preps from public, anon, authenticated;
grant select, delete on public.fm_task_preps to authenticated;
create policy fm_task_preps_own on public.fm_task_preps to authenticated
  using (exists (select from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid())));

-- 下調べを消した場合も list_tasks の差分に含める。作業予定や木の編集用の更新時刻は変えない。
create table fm_private.mcp_prep_changes (
  task_id uuid primary key references public.fm_tasks(id) on delete cascade,
  updated_at timestamptz not null
);
alter table fm_private.mcp_prep_changes enable row level security;
revoke all on fm_private.mcp_prep_changes from public, anon, authenticated;

create function fm_private.record_prep_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into fm_private.mcp_prep_changes(task_id, updated_at)
    select t.id, clock_timestamp() from public.fm_tasks t where t.id = coalesce(new.task_id, old.task_id)
    on conflict (task_id) do update set updated_at = clock_timestamp();
  return null;
end
$$;
create trigger fm_task_preps_changed after insert or update or delete on public.fm_task_preps
  for each row execute function fm_private.record_prep_change();

create function fm_private.remove_archived_prep() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.fm_task_preps where task_id = new.task_id and node_id = new.id;
  return null;
end
$$;
create trigger fm_task_node_prep_archived after update of archived_at on public.fm_task_nodes
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function fm_private.remove_archived_prep();

create function public.fm_mcp_save_prep(
  p_token_hash text, p_task_id uuid, p_node_id uuid, p_summary text, p_links jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  saved_at timestamptz;
begin
  if not g.prep_enabled then return '{"status":"consent_required"}'; end if;
  if not fm_private.mcp_material_ok(p_summary, 1200) or not fm_private.mcp_prep_links_ok(p_links)
    then return '{"status":"invalid"}'; end if;

  perform 1 from public.fm_tasks where id = p_task_id and user_id = g.user_id and status = 'open' for no key update;
  if not found or (p_node_id is not null and not exists (
    select from public.fm_task_nodes where task_id = p_task_id and id = p_node_id and user_id = g.user_id
      and is_action and archived_at is null and done_at is null
  )) then return '{"status":"not_found"}'; end if;
  if fm_private.mcp_remaining(g.user_id, 'prep') = 0 then return '{"status":"limit"}'; end if;

  insert into public.fm_task_preps(task_id, node_id, summary, links)
    values (p_task_id, p_node_id, p_summary, p_links)
    on conflict (task_id, node_id) do update
      set summary = excluded.summary, links = excluded.links, updated_at = clock_timestamp()
    returning updated_at into saved_at;
  insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'prep');
  return jsonb_build_object('status', 'saved', 'task_id', p_task_id, 'node_id', p_node_id, 'updated_at', saved_at);
end
$$;
revoke all on function fm_private.mcp_prep_links_ok(jsonb), fm_private.record_prep_change(),
  fm_private.remove_archived_prep(), public.fm_mcp_save_prep(text, uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.fm_mcp_save_prep(text, uuid, uuid, text, jsonb) to anon, authenticated;

create or replace function public.fm_mcp_tasks(p_token_hash text, p_updated_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at, 'planned_at', t.planned_at,
    'updated_at', greatest(t.updated_at, c.updated_at), 'steps', tree.steps, 'nodes', tree.nodes, 'next_action', tree.next_action
  ) || case when g.prep_enabled then jsonb_build_object(
    'origin', (select jsonb_build_object('kind', o.kind, 'label', o.label, 'excerpt', o.excerpt, 'url', o.url)
               from public.fm_task_origins o where o.task_id = t.id),
    'preps', (select coalesce(jsonb_agg(jsonb_build_object(
      'node_id', p.node_id, 'summary', p.summary, 'links', p.links, 'updated_at', p.updated_at
    ) order by p.node_id nulls first), '[]') from public.fm_task_preps p where p.task_id = t.id)
  ) else '{}'::jsonb end order by t.due_at nulls last, t.id), '[]')
  from public.fm_tasks t
  left join fm_private.mcp_prep_changes c on g.prep_enabled and c.task_id = t.id
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('title', n.title, 'minutes', 25, 'done', n.done)
              order by n.ordinal) filter (where n.is_action), '[]') steps,
           coalesce(jsonb_agg(jsonb_build_object(
             'id', n.id, 'parent_id', n.parent_id, 'title', n.title, 'done_criteria', n.done_criteria,
             'is_action', n.is_action, 'position', n.position, 'done', n.done
           ) order by n.ordinal), '[]') nodes,
           (jsonb_agg(jsonb_build_object('id', n.id, 'title', n.title) order by n.ordinal)
             filter (where n.is_action and not n.done))->0 next_action
    from fm_private.mcp_task_nodes(g.user_id, t.id) n
  ) tree
  where t.user_id = g.user_id and t.status = 'open'
    and (p_updated_since is null or greatest(t.updated_at, c.updated_at) > p_updated_since));
end
$$;

commit;
