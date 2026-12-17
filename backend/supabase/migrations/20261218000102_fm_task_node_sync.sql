begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 移行中は旧表への書き込みを止め、移行と同じトランザクションで同期を開始する。
lock table public.fm_tasks, public.fm_task_steps, public.fm_task_phases, public.fm_focus_sessions
  in share row exclusive mode;

do $$ begin
  if exists (select from public.fm_task_steps s join public.fm_tasks t on t.id = s.task_id
             where s.user_id <> t.user_id)
    or exists (select from public.fm_task_phases p join public.fm_tasks t on t.id = p.task_id
               where p.user_id <> t.user_id)
    or exists (select from public.fm_focus_sessions f join public.fm_tasks t on t.id = f.task_id
               left join public.fm_task_steps s on s.id = f.step_id
               where f.user_id <> t.user_id or f.user_id <> s.user_id)
    or exists (select from public.fm_task_phases p join public.fm_task_steps s on s.id = p.id) then
    raise check_violation using message = 'inconsistent legacy task ownership or identifiers';
  end if;
end $$;

with missing as (
  insert into public.fm_task_steps (user_id, task_id, title)
    select t.user_id, t.id, t.title from public.fm_tasks t
      where t.status = 'open' and not exists (select from public.fm_task_steps s where s.task_id = t.id)
    returning task_id
)
update public.fm_tasks set decompose_failed = true where id in (select task_id from missing);

insert into public.fm_task_nodes
  (id, user_id, task_id, title, done_criteria, is_action, position, phase_key, origin, done_at)
select p.id, p.user_id, p.task_id, p.title, coalesce(nullif(p.todo, ''), p.title), false,
       p.position, p.phase_key, 'ai', case when bool_and(s.done_at is not null) then max(s.done_at) end
from public.fm_task_phases p left join public.fm_task_steps s on s.phase_id = p.id
where not exists (select from public.fm_task_nodes n where n.id = p.id)
group by p.id;

insert into public.fm_task_nodes
  (id, user_id, task_id, parent_id, title, is_action, position, done_at, origin, started_at)
select s.id, s.user_id, s.task_id, s.phase_id, s.title, true, s.position, s.done_at, 'ai', min(f.started_at)
from public.fm_task_steps s left join public.fm_focus_sessions f
  on f.step_id = s.id and f.task_id = s.task_id and f.user_id = s.user_id
where not exists (select from public.fm_task_nodes n where n.id = s.id)
group by s.id;

-- 過去分は移行時に残っている関連だけ復元する。既に切れた一歩の ID は推測しない。
with history as (
  select f.id, t.kind, s.id as action_id, s.phase_id, p.phase_key
    from public.fm_focus_sessions f join public.fm_tasks t on t.id = f.task_id and t.user_id = f.user_id
    left join public.fm_task_steps s on s.id = f.step_id and s.task_id = t.id and s.user_id = t.user_id
    left join public.fm_task_phases p on p.id = s.phase_id and p.task_id = t.id
    where f.goal_ids is null
)
update public.fm_focus_sessions f set node_id = h.action_id, task_kind = h.kind, phase_key = h.phase_key,
  goal_ids = case when h.phase_id is null then '{}'::uuid[] else array[h.phase_id] end,
  end_reason = case when f.completed then 'completed' when f.ended_at is not null then 'stopped' end
from history h where f.id = h.id;

create or replace function fm_private.mirror_legacy_task_item() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  target_id uuid;
  item record;
begin
  if tg_op = 'UPDATE' and (old.id, old.user_id, old.task_id) is distinct from
      (new.id, new.user_id, new.task_id) then
    raise check_violation using message = 'task item identity cannot change';
  end if;
  if tg_op = 'DELETE' then
    if not exists (select from public.fm_tasks where id = old.task_id) then return null; end if;
    if tg_table_name = 'fm_task_phases' then
      update public.fm_task_nodes set parent_id = null
        where task_id = old.task_id and parent_id = old.id and archived_at is null;
    end if;
    -- 旧版が最後の一歩を外した枝は、本人の節・旧工程・現役の子がある親までたどる。
    target_id := old.id;
    while target_id is not null loop
      select parent_id, origin into item from public.fm_task_nodes
        where task_id = old.task_id and id = target_id and archived_at is null;
      exit when not found;
      exit when target_id <> old.id and (item.origin = 'user'
        or exists (select from public.fm_task_phases where id = target_id)
        or exists (select from public.fm_task_nodes where task_id = old.task_id
                   and parent_id = target_id and archived_at is null));
      if exists (select from public.fm_focus_sessions where task_id = old.task_id
          and (node_id = target_id or target_id = any(goal_ids)))
         or exists (select from public.fm_task_nodes where task_id = old.task_id and parent_id = target_id) then
        update public.fm_task_nodes set archived_at = clock_timestamp() where id = target_id;
      else
        delete from public.fm_task_nodes where id = target_id;
      end if;
      target_id := item.parent_id;
    end loop;
  elsif tg_table_name = 'fm_task_phases' then
    if tg_op = 'INSERT' then
      insert into public.fm_task_nodes
        (id, user_id, task_id, title, done_criteria, is_action, position, phase_key, origin)
      values (new.id, new.user_id, new.task_id, new.title, coalesce(nullif(new.todo, ''), new.title),
              false, new.position, new.phase_key, 'ai');
    else
      update public.fm_task_nodes set title = new.title, done_criteria = coalesce(nullif(new.todo, ''), new.title),
        phase_key = new.phase_key, position = new.position where id = new.id;
    end if;
  elsif pg_trigger_depth() > 1 and exists (
    select from public.fm_task_nodes where id = new.id and task_id = new.task_id and user_id = new.user_id
      and is_action and archived_at is null and title = new.title and done_at is not distinct from new.done_at
  ) then
    -- 木から投影した通し番号を兄弟間の順番に書き戻さない。完了取り消しは時刻が違うので通る。
    return null;
  elsif tg_op = 'INSERT' then
    insert into public.fm_task_nodes (id, user_id, task_id, parent_id, title, is_action, position, done_at, origin)
      values (new.id, new.user_id, new.task_id, new.phase_id, new.title, true, new.position, new.done_at, 'ai');
  else
    update public.fm_task_nodes set title = new.title, done_at = new.done_at,
      parent_id = case when old.phase_id is distinct from new.phase_id then new.phase_id else parent_id end,
      position = case when old.position <> new.position then new.position else position end,
      origin = case when old.title <> new.title then 'user' else origin end
      where id = new.id and task_id = new.task_id;
    if not found then raise insufficient_privilege using message = 'cannot sync task step with its action'; end if;
  end if;
  return null;
end $$;

create or replace function fm_private.sync_task_tree() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
  reached integer;
  actions uuid[];
begin
  for task in select distinct c.task_id from changed c join public.fm_tasks t on t.id = c.task_id order by c.task_id loop
    with recursive tree as (
      select id, is_action, position, done_at, archived_at, '{}'::uuid[] as ancestors
        from public.fm_task_nodes where task_id = task and parent_id is null
      union all
      select n.id, n.is_action, n.position, n.done_at, n.archived_at, p.ancestors || p.id
        from tree p join public.fm_task_nodes n on n.parent_id = p.id and n.task_id = task
        where not p.is_action and cardinality(p.ancestors) < 3
          and (p.archived_at is null or n.archived_at is not null)
    ) search depth first by position, id set path,
    descendants as (
      select unnest(ancestors) as goal_id, done_at from tree where is_action and archived_at is null
    ), progress as (
      select g.id, case when bool_and(d.done_at is not null) then max(d.done_at) end as done_at
      from tree g left join descendants d on d.goal_id = g.id
      where not g.is_action and g.archived_at is null group by g.id
    ), refresh_goals as (
      update public.fm_task_nodes n set done_at = p.done_at from progress p
        where n.id = p.id and n.done_at is distinct from p.done_at
    )
    select count(*), coalesce(array_agg(id order by path) filter (where is_action and archived_at is null), '{}')
      into reached, actions from tree;
    if reached <> (select count(*) from public.fm_task_nodes where task_id = task) then
      raise check_violation using message = 'invalid task tree parent, cycle or depth';
    end if;

    -- 旧表からの同期・ゴールの完了再計算・集中の開始記録は、旧表に再投影しない。
    if pg_trigger_depth() > 1 then continue; end if;
    delete from public.fm_task_steps where task_id = task and not (id = any(actions));
    insert into public.fm_task_steps as s (id, user_id, task_id, phase_id, title, minutes, position, done_at)
      select n.id, n.user_id, task, p.id, n.title, 25, a.ord - 1, n.done_at
        from unnest(actions) with ordinality as a(id, ord)
        join public.fm_task_nodes n on n.id = a.id
        left join public.fm_task_phases p on p.id = n.parent_id and p.task_id = task
      on conflict (id) do update set phase_id = excluded.phase_id, title = excluded.title,
        minutes = 25, position = excluded.position, done_at = excluded.done_at
      where s.task_id = task and (s.phase_id, s.title, s.minutes, s.position, s.done_at)
        is distinct from (excluded.phase_id, excluded.title, 25, excluded.position, excluded.done_at);
    -- 同じ工程キーで旧版が再分解しても、退避先の UUID を再利用させない。
    delete from public.fm_task_phases p where p.task_id = task and not exists (
      select from public.fm_task_nodes n where n.task_id = task and n.id = p.id and n.archived_at is null
    );
    update public.fm_tasks set updated_at = clock_timestamp() where id = task;
  end loop;
  return null;
end $$;
revoke all on function fm_private.mirror_legacy_task_item(), fm_private.sync_task_tree() from public, anon, authenticated;

create or replace trigger fm_guard_task_node before insert or update or delete on public.fm_task_nodes
  for each row execute function fm_private.guard_task_node();
create or replace trigger fm_insert_task_nodes after insert on public.fm_task_nodes
  referencing new table as changed for each statement execute function fm_private.sync_task_tree();
create or replace trigger fm_update_task_nodes after update on public.fm_task_nodes
  referencing new table as changed for each statement execute function fm_private.sync_task_tree();
create or replace trigger fm_delete_task_nodes after delete on public.fm_task_nodes
  referencing old table as changed for each statement execute function fm_private.sync_task_tree();
create or replace trigger fm_mirror_steps after insert or update or delete on public.fm_task_steps
  for each row execute function fm_private.mirror_legacy_task_item();
create or replace trigger fm_mirror_phases after insert or update or delete on public.fm_task_phases
  for each row execute function fm_private.mirror_legacy_task_item();
create or replace trigger fm_snapshot_task_focus before insert or update on public.fm_focus_sessions
  for each row execute function fm_private.snapshot_task_focus();
create or replace trigger fm_note_action_start after insert or update on public.fm_focus_sessions
  for each row when (new.node_id is not null) execute function fm_private.note_action_start();

grant select, insert, update, delete on public.fm_task_nodes to authenticated;

-- 旧版は一歩の切替後に Worker が全完了を判定する。ここではロック順だけを計画の入れ替えにそろえる。
create or replace function public.fm_set_step_done(p_step_id uuid, p_done_at timestamptz, p_plan_date date)
returns setof public.fm_task_steps
language plpgsql security invoker set search_path = '' as $$
declare
  step public.fm_task_steps%rowtype;
begin
  perform 1 from public.fm_tasks where id = (select task_id from public.fm_task_steps where id = p_step_id)
    for update;
  if not found then return; end if;
  select * into step from public.fm_task_steps where id = p_step_id for update;
  if not found then return; end if;

  if step.done_at is null or p_done_at is null then
    update public.fm_task_steps set done_at = p_done_at where id = p_step_id returning * into step;
    if p_done_at is null then
      update public.fm_placements set outcome = 'pending', done_at = null
      where step_id = p_step_id and plan_date = p_plan_date and outcome = 'done';
    else
      update public.fm_placements set outcome = 'done', done_at = p_done_at
      where step_id = p_step_id and plan_date = p_plan_date and outcome = 'pending';
    end if;
  end if;
  return next step;
end $$;

-- 共有先の完了は既存トリガーから伝わる。リンク先の本人の一歩だけを完了し、取り消し対象を残す。
create or replace function fm_private.complete_linked_steps() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select from public.fm_group_task_links where fm_task_id = new.id and user_id = new.user_id)
    then return null; end if;
  with completed as (
    update public.fm_task_steps set done_at = new.completed_at
      where task_id = new.id and user_id = new.user_id and done_at is null returning id
  )
  update public.fm_tasks set completed_step_ids = (select array_agg(id) from completed)
    where id = new.id and exists (select from completed);
  return null;
end $$;
revoke all on function fm_private.complete_linked_steps() from public, anon, authenticated;
create or replace trigger fm_complete_linked_steps after update of status on public.fm_tasks for each row
  when (old.status <> 'done' and new.status = 'done' and new.completed_at is not null and pg_trigger_depth() > 0)
  execute function fm_private.complete_linked_steps();

commit;
