begin;

alter table public.fm_tasks drop constraint fm_tasks_source_check;
alter table public.fm_tasks add constraint fm_tasks_source_check
  check (source in ('manual', 'call', 'watch', 'import', 'mcp', 'team'));

create function public.fm_group_plan_task(p_group_task_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  task public.fm_group_tasks;
  inbox_id uuid;
begin
  -- 別のグループから同時に取り込む場合も、本人の件数確認と追加を直列にする。
  perform pg_advisory_xact_lock(hashtextextended('fm_group_plan_task:' || actor::text, 0));

  select t.* into task from public.fm_group_tasks t
    join public.fm_group_groups g on g.id = t.group_id and g.status = 'active'
    join public.fm_group_memberships m on m.group_id = g.id and m.user_id = actor and m.status = 'active'
    join public.fm_group_task_assignments a on a.task_id = t.id and a.user_id = actor
    where t.id = p_group_task_id and t.scope = 'team'
    for share of g, m, t, a;
  if not found then raise insufficient_privilege; end if;

  select fm_task_id into inbox_id from public.fm_group_task_links
    where group_task_id = task.id and user_id = actor;
  if found then return inbox_id; end if;
  if task.status = 'done' then raise invalid_parameter_value; end if;

  if (select count(*) from public.fm_tasks
      where user_id = actor and source = 'team' and created_at > now() - interval '1 day') >= 20 then
    raise exception 'too many team tasks' using errcode = '54000';
  end if;

  insert into public.fm_tasks (user_id, title, due_at, status, source)
    values (actor, task.title, (task.due_at + time '23:59') at time zone 'Asia/Tokyo', 'inbox', 'team')
    returning id into inbox_id;
  insert into public.fm_task_steps (user_id, task_id, title) values (actor, inbox_id, task.title);
  insert into public.fm_group_task_links (user_id, fm_task_id, group_task_id, direction)
    values (actor, inbox_id, task.id, 'to_felsmata');
  return inbox_id;
end $$;

-- 2026-12-10 21:55 JST 本人決定: 担当の1人が完了すると、全員の個人タスクも完了になる。
-- 取り込んだタスク（to_felsmata）の完了も、個人側からグループ側へ、グループ側から全員の個人側へ伝える。
-- 000800 は適用済みで、to_group に限る版と限らない版がありうるため、向きを限らない形でここで置き換える。
create or replace function fm_private.sync_linked_done() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_tasks' then
    update public.fm_group_tasks g set status = 'done' from public.fm_group_task_links l
      where l.fm_task_id = new.id and l.group_task_id = g.id and g.status <> 'done';
  else
    -- fm_complete_task と同じ後始末を、操作した人ではなくリンク先の本人の配置に適用する。
    with completed as (
      update public.fm_tasks t set status = 'done', completed_at = coalesce(t.completed_at, now())
        from public.fm_group_task_links l
        where l.group_task_id = new.id and l.fm_task_id = t.id and t.status <> 'done'
        returning t.id, t.user_id
    )
    update public.fm_placements p set outcome = 'dropped' from completed c
      where p.task_id = c.id and p.user_id = c.user_id and p.outcome = 'pending';
  end if;
  return new;
end $$;

revoke all on function public.fm_group_plan_task(uuid) from public, anon;
grant execute on function public.fm_group_plan_task(uuid) to authenticated;

commit;
