-- 承認の再送が owner の降格にならないよう、所属変更と同じ順番でロックする。
-- TODO(Q15): 保持方針の決定後、所属・タスクの変更と同じトランザクションで監査記録を残す。
create function public.fm_group_approve_membership(p_group_id uuid, p_user_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id for update;
  if not found or public.fm_group_role(p_group_id, true) is distinct from 'owner' then
    raise insufficient_privilege;
  end if;
  if exists (select from public.fm_group_memberships
      where group_id = p_group_id and user_id = p_user_id and status = 'active') then return; end if;
  perform public.fm_group_set_membership(p_group_id, p_user_id, 'active');
end $$;

create function public.fm_group_assign_task(p_group_id uuid, p_task_id uuid, p_user_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare actual_group uuid;
begin
  insert into public.fm_group_task_assignments(task_id, user_id) values (p_task_id, p_user_id)
    returning team_group_id into actual_group;
  if actual_group is distinct from p_group_id then raise insufficient_privilege; end if;
end $$;

revoke all on function public.fm_group_approve_membership(uuid, uuid), public.fm_group_assign_task(uuid, uuid, uuid) from public, anon;
grant execute on function public.fm_group_approve_membership(uuid, uuid), public.fm_group_assign_task(uuid, uuid, uuid) to authenticated;
