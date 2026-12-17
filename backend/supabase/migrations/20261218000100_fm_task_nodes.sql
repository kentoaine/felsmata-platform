begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table public.fm_task_nodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  parent_id uuid,
  title text not null check (char_length(title) between 1 and 120),
  done_criteria text check (char_length(done_criteria) between 1 and 400),
  is_action boolean not null,
  position integer not null default 0,
  done_at timestamptz,
  origin text not null default 'user' check (origin in ('ai', 'user')),
  phase_key text check (phase_key ~ '^[a-z][a-z0-9_]{1,31}$'),
  started_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp(),
  check (is_action = (done_criteria is null)),
  check (parent_id is distinct from id),
  unique (task_id, id),
  foreign key (task_id, parent_id) references public.fm_task_nodes (task_id, id)
);
create index fm_task_nodes_children on public.fm_task_nodes (task_id, parent_id, position, id);
create index fm_task_nodes_owner on public.fm_task_nodes (user_id, task_id) where archived_at is null;

alter table public.fm_task_nodes enable row level security;
-- 旧表との同期を有効にするマイグレーションで本人に権限を付ける。
revoke all on public.fm_task_nodes from public, anon, authenticated;
create policy fm_task_nodes_own on public.fm_task_nodes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy fm_task_nodes_own_task on public.fm_task_nodes as restrictive for all to authenticated
  using (true) with check (exists (
    select from public.fm_tasks t where t.id = fm_task_nodes.task_id and t.user_id = fm_task_nodes.user_id
  ));

-- 同じ表を RLS から再帰参照せず、親の所属を複合外部キー、木の形を文単位のトリガーで検証する。
create function fm_private.guard_task_node() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (old.id, old.user_id, old.task_id, old.is_action) is distinct from
       (new.id, new.user_id, new.task_id, new.is_action) then
      raise check_violation using message = 'task node identity cannot change';
    end if;
    if pg_trigger_depth() = 1 and
       (old.parent_id, old.title, old.done_criteria, old.position, old.phase_key) is distinct from
       (new.parent_id, new.title, new.done_criteria, new.position, new.phase_key) then
      new.origin := 'user';
    end if;
    new.updated_at := clock_timestamp();
  end if;

  perform 1 from public.fm_tasks
    where id = coalesce(new.task_id, old.task_id) and user_id = coalesce(new.user_id, old.user_id)
    for no key update;
  if tg_op = 'DELETE' then return old; end if;
  if not found then raise insufficient_privilege; end if;
  return new;
end $$;
revoke all on function fm_private.guard_task_node() from public, anon, authenticated;

alter table public.fm_day_assignments add column action_count integer check (action_count > 0);

commit;
