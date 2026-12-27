begin;

-- 直近の引き受けの件数と、担当待ちのタスクと同じ種類を終えた人だけを返す。返答の日時と見送りは返さない。
create function public.fm_group_distribution_history(p_group_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  return jsonb_build_object('accepted', (
    select coalesce(jsonb_agg(jsonb_build_object('user_id', recent.user_id, 'count', recent.total) order by recent.user_id), '[]'::jsonb)
    from (
      select r.user_id, count(*) as total
      from public.fm_group_task_requests r
      join public.fm_group_memberships m on m.group_id = r.group_id and m.user_id = r.user_id and m.status = 'active'
      where r.group_id = p_group_id and r.status = 'accepted' and r.resolved_at >= now() - interval '28 days'
      group by r.user_id
    ) recent
  ), 'experienced', (
    select coalesce(jsonb_agg(jsonb_build_object('task_id', t.id, 'user_ids', finished.user_ids) order by t.id), '[]'::jsonb)
    from public.fm_group_tasks t
    join (
      select d.type_id, jsonb_agg(distinct a.user_id) as user_ids
      from public.fm_group_tasks d join public.fm_group_task_assignments a on a.task_id = d.id
      -- 種類を選ばないタスクは「その他」に入るので、同じ種類の経験とみなさない。
      where d.group_id = p_group_id and d.scope = 'team' and d.status = 'done'
        and d.type_id <> '00000000-0000-0000-0000-000000000000'
      group by d.type_id
    ) finished on finished.type_id = t.type_id
    where t.group_id = p_group_id and t.scope = 'team' and t.status in ('todo','doing')
      and not exists (select from public.fm_group_task_assignments a where a.task_id = t.id)
  ));
end $$;

revoke all on function public.fm_group_distribution_history(uuid) from public, anon;
grant execute on function public.fm_group_distribution_history(uuid) to authenticated;

commit;
