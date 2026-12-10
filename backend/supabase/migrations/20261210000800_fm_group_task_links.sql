begin;

create table public.fm_group_task_links (
  user_id uuid not null references auth.users on delete cascade,
  fm_task_id uuid primary key references public.fm_tasks on delete cascade,
  group_task_id uuid not null references public.fm_group_tasks on delete cascade,
  direction text not null check (direction in ('to_group', 'to_felsmata')),
  created_at timestamptz not null default now(),
  unique (group_task_id, user_id),
  foreign key (group_task_id, user_id) references public.fm_group_task_assignments (task_id, user_id) on delete cascade
);

alter table public.fm_group_task_links enable row level security;
revoke all on public.fm_group_task_links from public, anon, authenticated;
grant select on public.fm_group_task_links to authenticated;
create policy own_read on public.fm_group_task_links for select to authenticated
  using (user_id = (select fm_private.group_user_id()));

create function public.fm_group_share_task(p_group_id uuid, p_fm_task_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  task public.fm_tasks;
  mirror_id uuid;
  shared_group_id uuid;
begin
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  -- 同じタスクの共有を直列にし、確認からリンク作成までの間に完了・削除されるのも防ぐ。
  select * into task from public.fm_tasks where id = p_fm_task_id and user_id = actor and status = 'open' for update;
  if not found then raise insufficient_privilege; end if;

  select g.id, g.group_id into mirror_id, shared_group_id
    from public.fm_group_task_links l join public.fm_group_tasks g on g.id = l.group_task_id
    where l.fm_task_id = task.id and l.direction = 'to_group';
  if found then
    if shared_group_id <> p_group_id then
      raise exception using errcode = '23505', message = 'already shared to another group';
    end if;
    return mirror_id;
  end if;

  insert into public.fm_group_tasks (group_id, scope, title, due_at, created_by)
    values (p_group_id, 'personal', task.title, (task.due_at at time zone 'Asia/Tokyo')::date, actor)
    returning id into mirror_id;
  insert into public.fm_group_task_links (user_id, fm_task_id, group_task_id, direction)
    values (actor, task.id, mirror_id, 'to_group');
  return mirror_id;
end $$;

create function public.fm_group_unshare_task(p_group_task_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.fm_group_tasks t using public.fm_group_task_links l
    where t.id = p_group_task_id and l.group_task_id = t.id and l.direction = 'to_group'
      and l.user_id = (select fm_private.group_user_id());
$$;

-- 鏡の有無と転記してよい値を、呼び出し元のリンク閲覧権限に依存せず取得する。
create function fm_private.mirror_task_source(p_group_task_id uuid) returns table (title text, due_at date)
language sql stable security definer set search_path = '' as $$
  select t.title, (t.due_at at time zone 'Asia/Tokyo')::date
    from public.fm_group_task_links l join public.fm_tasks t on t.id = l.fm_task_id
    where l.group_task_id = p_group_task_id and l.direction = 'to_group'
$$;
revoke all on function fm_private.mirror_task_source(uuid) from public, anon, authenticated;

-- fm_private の USAGE と補助関数の EXECUTE は利用者に付けず、トリガー内でだけ照合する。
create or replace function fm_private.prepare_group_task() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  source_title text;
  source_due date;
begin
  if tg_op = 'UPDATE'
      and (new.title, new.type_id, new.start_at, new.due_at) is distinct from (old.title, old.type_id, old.start_at, old.due_at) then
    if old.created_by <> auth.uid() and public.fm_group_role(old.group_id, true) = 'member' then
      raise insufficient_privilege using message = '担当者が変更できるのはタスクの状態だけです';
    end if;
    select s.title, s.due_at into source_title, source_due from fm_private.mirror_task_source(old.id) s;
    if found and (pg_trigger_depth() = 1
        or (new.type_id, new.start_at) is distinct from (old.type_id, old.start_at)
        or (new.title, new.due_at) is distinct from (source_title, source_due)) then
      raise insufficient_privilege using message = 'FELSMATA から共有したタスクは状態だけ変更できます';
    end if;
  end if;
  new.completed_at := case when new.status = 'done' then coalesce(old.completed_at, now()) end;
  return new;
end $$;

create function fm_private.sync_shared_task_details() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_group_tasks g set title = new.title, due_at = (new.due_at at time zone 'Asia/Tokyo')::date
    from public.fm_group_task_links l
    where l.fm_task_id = new.id and l.direction = 'to_group' and g.id = l.group_task_id;
  return new;
end $$;
create trigger fm_task_link_details after update of title, due_at on public.fm_tasks for each row
  when ((old.title, old.due_at) is distinct from (new.title, new.due_at)) execute function fm_private.sync_shared_task_details();

-- to_felsmata は未決、T4 で決める。
create function fm_private.sync_linked_done() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_tasks' then
    update public.fm_group_tasks g set status = 'done' from public.fm_group_task_links l
      where l.fm_task_id = new.id and l.direction = 'to_group' and l.group_task_id = g.id and g.status <> 'done';
  else
    -- fm_complete_task と同じ後始末を、操作した人ではなくリンク先の本人の配置に適用する。
    with completed as (
      update public.fm_tasks t set status = 'done', completed_at = coalesce(t.completed_at, now())
        from public.fm_group_task_links l
        where l.group_task_id = new.id and l.direction = 'to_group' and l.fm_task_id = t.id and t.status <> 'done'
        returning t.id, t.user_id
    )
    update public.fm_placements p set outcome = 'dropped' from completed c
      where p.task_id = c.id and p.user_id = c.user_id and p.outcome = 'pending';
  end if;
  return new;
end $$;

create trigger fm_task_link_done after update of status on public.fm_tasks for each row
  when (old.status <> 'done' and new.status = 'done') execute function fm_private.sync_linked_done();
create trigger fm_group_task_link_done after update of status on public.fm_group_tasks for each row
  when (old.status <> 'done' and new.status = 'done') execute function fm_private.sync_linked_done();

create function fm_private.delete_shared_task_mirror() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.fm_group_tasks g using public.fm_group_task_links l
    where l.fm_task_id = old.id and l.direction = 'to_group' and g.id = l.group_task_id;
  return old;
end $$;
-- リンクが外部キーの cascade で消える前に、本人が出した鏡を削除する。
create trigger fm_task_delete_mirror before delete on public.fm_tasks
  for each row execute function fm_private.delete_shared_task_mirror();

revoke all on function fm_private.sync_shared_task_details(), fm_private.sync_linked_done(),
  fm_private.delete_shared_task_mirror() from public, anon, authenticated;
revoke all on function public.fm_group_share_task(uuid, uuid), public.fm_group_unshare_task(uuid) from public, anon;
grant execute on function public.fm_group_share_task(uuid, uuid), public.fm_group_unshare_task(uuid) to authenticated;

commit;
