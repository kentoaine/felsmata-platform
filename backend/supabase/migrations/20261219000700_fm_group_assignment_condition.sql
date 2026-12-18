begin;

drop function public.fm_group_assign_task(uuid, uuid, uuid) restrict;
create function public.fm_group_assign_task(
  p_group_id uuid, p_task_id uuid, p_user_id uuid, p_if_unassigned boolean default false
) returns void language plpgsql security invoker set search_path = '' as $$
declare actual_group uuid;
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  -- 担当がまだ 0 行でも、同じタスクへの通常の追加と配分の確定を直列にする。
  perform pg_advisory_xact_lock(hashtextextended('fm_group_assign_task:' || p_group_id::text || ':' || p_task_id::text, 0));
  if p_if_unassigned and not exists (
    select from public.fm_group_tasks t
    where t.group_id = p_group_id and t.id = p_task_id and t.scope = 'team' and t.status in ('todo', 'doing')
      and not exists (select from public.fm_group_task_assignments a where a.task_id = t.id)
  ) then
    raise sqlstate 'PT409' using message = 'task no longer available';
  end if;
  insert into public.fm_group_task_assignments(task_id, user_id) values (p_task_id, p_user_id)
    returning team_group_id into actual_group;
  if actual_group is distinct from p_group_id then raise insufficient_privilege; end if;
end $$;

revoke all on function public.fm_group_assign_task(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.fm_group_assign_task(uuid, uuid, uuid, boolean) to authenticated;

commit;
