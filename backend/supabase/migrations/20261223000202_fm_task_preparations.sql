begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.preparation_links_ok(p_links text[]) returns boolean
language sql immutable set search_path = '' as $$
  select cardinality(p_links) <= 5 and not exists (
    select from unnest(p_links) link where not coalesce(fm_private.mcp_url_ok(link), false))
$$;

-- 接続した AI が調べた要約とリンク。タスク全体か行動1つに1件で、付け直すと置き換わる。
create table public.fm_task_preparations (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  node_id uuid,
  summary text not null check (fm_private.context_text_ok(summary, 300)),
  links text[] not null check (fm_private.preparation_links_ok(links)),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (task_id, node_id) references public.fm_task_nodes(task_id, id) on delete cascade,
  unique nulls not distinct (task_id, node_id)
);
alter table public.fm_task_preparations enable row level security;
revoke all on public.fm_task_preparations from public, anon, authenticated;
grant select on public.fm_task_preparations to authenticated;
create policy fm_task_preparations_own on public.fm_task_preparations for select to authenticated
  using (exists (select from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid())));

create function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[]
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if not fm_private.mcp_writes_context(g) then return '{"error":"insufficient_scope"}'; end if;
  if not exists (select from public.fm_tasks t where t.id = p_task and t.user_id = g.user_id and t.status = 'open' and t.completed_at is null)
    or (p_action is not null and not exists (select from public.fm_task_nodes n where n.id = p_action and n.task_id = p_task
      and n.is_action and n.done_at is null and n.archived_at is null)) then return '{"status":"not_found"}'; end if;
  if fm_private.mcp_remaining(g.user_id, 'preparation') = 0 then return '{"status":"limit"}'; end if;
  insert into public.fm_task_preparations(task_id, node_id, summary, links) values (p_task, p_action, p_summary, p_links)
    on conflict (task_id, node_id) do update set summary = excluded.summary, links = excluded.links, updated_at = excluded.updated_at;
  insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'preparation');
  return '{"status":"saved"}';
exception when integrity_constraint_violation then
  return '{"status":"invalid"}';
end
$$;

revoke all on function fm_private.preparation_links_ok(text[]),
  public.fm_mcp_attach_preparation(text, uuid, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.fm_mcp_attach_preparation(text, uuid, uuid, text, text[]) to anon, authenticated;
commit;
