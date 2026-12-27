begin;

alter table public.fm_group_task_requests add column notice_claimed_at timestamptz;

create or replace function public.fm_group_task_notice(
  p_group_id uuid, p_request_id uuid, p_requested_by uuid, p_provider text
) returns table (
  title text, due_at date, recipient text, slack_user_id text, action_id uuid,
  token_cipher text, workspace_id text, channel_id text, revision bigint, disabled boolean
) language plpgsql security definer set search_path = '' as $$
declare
  destination record;
  req public.fm_group_task_requests;
  configured_at timestamptz;
begin
  perform from public.fm_group_groups where id = p_group_id and status = 'active' for share;
  if not found then return; end if;
  select c.updated_at into configured_at from public.fm_group_connector_connections c
    where c.group_id = p_group_id and c.provider = p_provider and c.disabled_at is null and c.channel_id is not null;
  if not found then return; end if;
  select * into strict destination from public.fm_group_connector_target(p_group_id, p_provider);
  update public.fm_group_task_requests r
    set notice_claimed_at = clock_timestamp(), notice_id = coalesce(r.notice_id,gen_random_uuid()),
      notice_revisions = r.notice_revisions || jsonb_build_object(p_provider,destination.revision)
    where r.id = p_request_id and r.group_id = p_group_id and r.requested_by = p_requested_by
      and r.status = 'pending' and r.created_at >= configured_at and not (r.notice_revisions ? p_provider)
      and not exists (select from public.fm_group_task_requests prior
        where prior.task_id = r.task_id and prior.user_id = r.user_id and prior.id <> r.id
          and prior.notice_claimed_at > clock_timestamp() - interval '1 minute')
      and exists (select from public.fm_group_tasks t where t.group_id = r.group_id and t.id = r.task_id
        and t.scope = 'team' and t.status in ('todo','doing'))
      and exists (select from public.fm_group_memberships m where m.group_id = r.group_id
        and m.user_id = r.user_id and m.status = 'active')
      and exists (select from public.fm_group_memberships m where m.group_id = r.group_id
        and m.user_id = r.requested_by and m.status = 'active')
    returning r.* into req;
  if not found then return; end if;
  return query select t.title, t.due_at, left(req.user_id::text, 8), s.slack_user_id, req.notice_id,
      destination.token_cipher, destination.workspace_id, destination.channel_id, destination.revision, destination.disabled
    from public.fm_group_tasks t left join fm_private.group_slack_members s
      on p_provider = 'slack' and s.group_id = p_group_id and s.user_id = req.user_id
    where t.id = req.task_id and t.group_id = p_group_id and t.scope = 'team';
end $$;

revoke all on function public.fm_group_task_notice(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.fm_group_task_notice(uuid,uuid,uuid,text) to service_role;

commit;
