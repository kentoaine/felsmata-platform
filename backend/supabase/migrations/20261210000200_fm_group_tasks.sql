-- Q8/Q14 おすすめ案で仮置き
-- fm_tasks とは別に、グループごとの種類を1つ選ぶ。個人タスクは作成者の在籍中だけ共有する。
create table public.fm_group_task_types (
  group_id uuid not null references public.fm_group_groups on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  color_token text not null default 'text-2',
  position int not null default 0,
  primary key (group_id, id), unique (group_id, name),
  check ((id = '00000000-0000-0000-0000-000000000000') = (name = 'その他'))
);
create table public.fm_group_tasks (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.fm_group_groups on delete cascade,
  scope text not null check (scope in ('personal', 'team')),
  title text not null check (char_length(title) between 1 and 120),
  type_id uuid not null default '00000000-0000-0000-0000-000000000000',
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  start_at date, due_at date, check (start_at <= due_at),
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(), completed_at timestamptz,
  foreign key (group_id, type_id) references public.fm_group_task_types on delete set default (type_id)
);
create index fm_group_tasks_group_type on public.fm_group_tasks (group_id, type_id);

-- チーム担当は active の所属に直接結ぶ。割り当てと脱退が競合しても外部キーが整合性を守る。
alter table public.fm_group_memberships add unique (group_id, user_id, status);
create table public.fm_group_task_assignments (
  task_id uuid not null references public.fm_group_tasks on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  assigned_by uuid default auth.uid() references auth.users on delete set null,
  assigned_at timestamptz not null default now(),
  team_group_id uuid,
  required_status text generated always as ('active'::text) stored,
  primary key (task_id, user_id),
  foreign key (team_group_id, user_id, required_status)
    references public.fm_group_memberships (group_id, user_id, status) on delete cascade
);
create index fm_group_assignments_group_user on public.fm_group_task_assignments (team_group_id, user_id);

create function fm_private.seed_group_task_types(p_group_id uuid) returns void
language sql set search_path = '' as $$
  insert into public.fm_group_task_types (group_id, id, name, color_token, position) values
    (p_group_id, gen_random_uuid(), '緊急', 'lavender', 0),
    (p_group_id, gen_random_uuid(), '宿題', 'blue', 1),
    (p_group_id, gen_random_uuid(), '定例', 'action', 2),
    (p_group_id, '00000000-0000-0000-0000-000000000000', 'その他', 'text-2', 3)
  on conflict (group_id, name) do nothing;
$$;
create function fm_private.seed_new_group_task_types() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.seed_group_task_types(new.id);
  return new;
end $$;
create trigger fm_group_seed_task_types after insert on public.fm_group_groups
  for each row execute function fm_private.seed_new_group_task_types();
select fm_private.seed_group_task_types(id) from public.fm_group_groups;

create function fm_private.set_assignment_group() returns trigger
language plpgsql set search_path = '' as $$
declare
  task public.fm_group_tasks;
begin
  select * into task from public.fm_group_tasks where id = new.task_id;
  if task.scope = 'personal' and new.user_id <> task.created_by then
    raise insufficient_privilege using message = '個人タスクの担当は作成者本人に限ります';
  end if;
  new.team_group_id := case when task.scope = 'team' then task.group_id end;
  return new;
end $$;
create trigger fm_group_assignment_group before insert on public.fm_group_task_assignments
  for each row execute function fm_private.set_assignment_group();
create function fm_private.assign_personal_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.fm_group_task_assignments (task_id, user_id, assigned_by)
    values (new.id, new.created_by, new.created_by);
  return new;
end $$;
create trigger fm_group_personal_assignee after insert on public.fm_group_tasks
  for each row when (new.scope = 'personal') execute function fm_private.assign_personal_task();
create function fm_private.remove_team_assignments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.fm_group_task_assignments where team_group_id = old.group_id and user_id = old.user_id;
  return new;
end $$;
create trigger fm_group_remove_assignments before update of status on public.fm_group_memberships
  for each row when (old.status = 'active' and new.status <> 'active') execute function fm_private.remove_team_assignments();

alter table public.fm_group_task_types enable row level security;
alter table public.fm_group_tasks enable row level security;
alter table public.fm_group_task_assignments enable row level security;
revoke all on public.fm_group_task_types, public.fm_group_tasks, public.fm_group_task_assignments from public, anon, authenticated;
grant select, insert, update (name, color_token, position), delete on public.fm_group_task_types to authenticated;
grant select, insert (id, group_id, scope, title, type_id, status, start_at, due_at, created_by),
  update (title, type_id, status, start_at, due_at), delete on public.fm_group_tasks to authenticated;
grant select, insert (task_id, user_id), delete on public.fm_group_task_assignments to authenticated;
create policy fm_group_types_read on public.fm_group_task_types for select to authenticated
  using (public.fm_group_role(group_id) is not null);
create policy fm_group_types_manage on public.fm_group_task_types for all to authenticated
  using (public.fm_group_role(group_id, true) = 'owner') with check (public.fm_group_role(group_id, true) = 'owner');
create policy fm_group_keep_fallback on public.fm_group_task_types as restrictive for delete to authenticated
  using (name <> 'その他');

create policy fm_group_tasks_read on public.fm_group_tasks for select to authenticated
  using (public.fm_group_role(group_id) is not null and (scope = 'team' or exists (
    select 1 from public.fm_group_memberships m
    where m.group_id = fm_group_tasks.group_id and m.user_id = created_by and m.status = 'active'
  )));
create policy fm_group_tasks_create on public.fm_group_tasks for insert to authenticated
  with check (public.fm_group_role(group_id, true) is not null and created_by = (select auth.uid()));
-- 担当表の SELECT はタスクの RLS を参照するため、更新可否では本人の担当だけを直接確かめる。
create function fm_private.is_team_task_assignee(p_task_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.fm_group_task_assignments
    where task_id = p_task_id and user_id = (select auth.uid()) and public.fm_group_role(team_group_id, true) is not null)
$$;
revoke all on function fm_private.is_team_task_assignee(uuid) from public, anon;
grant execute on function fm_private.is_team_task_assignee(uuid) to authenticated;
create policy fm_group_tasks_edit on public.fm_group_tasks for update to authenticated
  using (public.fm_group_role(group_id, true) is not null and (created_by = (select auth.uid()) or
    (scope = 'team' and (public.fm_group_role(group_id, true) = 'owner' or fm_private.is_team_task_assignee(id)))))
  with check (public.fm_group_role(group_id, true) is not null);
create policy fm_group_tasks_delete on public.fm_group_tasks for delete to authenticated
  using (public.fm_group_role(group_id, true) is not null and
    (created_by = (select auth.uid()) or (scope = 'team' and public.fm_group_role(group_id, true) = 'owner')));

create function fm_private.prepare_group_task() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.created_by <> auth.uid() and public.fm_group_role(old.group_id, true) = 'member'
      and (new.title, new.type_id, new.start_at, new.due_at) is distinct from (old.title, old.type_id, old.start_at, old.due_at) then
    raise insufficient_privilege using message = '担当者が変更できるのはタスクの状態だけです';
  end if;
  new.completed_at := case when new.status = 'done' then coalesce(old.completed_at, now()) end;
  return new;
end $$;
create trigger fm_group_prepare_task before insert or update on public.fm_group_tasks
  for each row execute function fm_private.prepare_group_task();
create policy fm_group_assignments_read on public.fm_group_task_assignments for select to authenticated
  using (exists (select 1 from public.fm_group_tasks t where t.id = task_id));
create policy fm_group_assignments_add on public.fm_group_task_assignments for insert to authenticated
  with check (public.fm_group_role(team_group_id, true) is not null);
create policy fm_group_assignments_remove on public.fm_group_task_assignments for delete to authenticated
  using (public.fm_group_role(team_group_id, true) is not null);
revoke all on function fm_private.seed_group_task_types(uuid), fm_private.seed_new_group_task_types(),
  fm_private.set_assignment_group(), fm_private.assign_personal_task(), fm_private.remove_team_assignments(),
  fm_private.prepare_group_task() from public, anon, authenticated;
