begin;

create table public.fm_group_task_requests (
  id uuid primary key,
  group_id uuid not null,
  task_id uuid not null references public.fm_group_tasks on delete cascade,
  requested_by uuid not null,
  user_id uuid not null,
  status text not null default 'pending' check (status in ('pending','accepted','declined','withdrawn','superseded')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check ((status = 'pending') = (resolved_at is null)),
  foreign key (group_id, requested_by) references public.fm_group_memberships on delete cascade,
  foreign key (group_id, user_id) references public.fm_group_memberships on delete cascade
);
create unique index fm_group_task_one_request on public.fm_group_task_requests (task_id) where status = 'pending';
create index fm_group_task_requests_task on public.fm_group_task_requests (task_id);
create index fm_group_task_requests_sender on public.fm_group_task_requests (group_id, requested_by);
create index fm_group_task_requests_recipient on public.fm_group_task_requests (group_id, user_id);
create index fm_group_task_requests_passed on public.fm_group_task_requests (group_id, task_id, user_id)
  where status = 'declined';

alter table public.fm_group_task_requests enable row level security;
revoke all on public.fm_group_task_requests from public, anon, authenticated;
grant select (id, group_id, task_id, requested_by, user_id, status) on public.fm_group_task_requests to authenticated;
create policy pending_team_requests on public.fm_group_task_requests for select to authenticated
  using (status = 'pending' and public.fm_group_role(group_id, true) is not null and exists (
    select from public.fm_group_tasks t where t.id = task_id and t.group_id = fm_group_task_requests.group_id
      and t.scope = 'team' and t.status in ('todo','doing')
  ));

create function fm_private.lock_request_task(p_group_id uuid, p_task_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id and status = 'active' for share;
  if not found or public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_group_assign_task:' || p_group_id::text || ':' || p_task_id::text, 0));
  perform from public.fm_group_tasks where id = p_task_id and group_id = p_group_id
    and scope = 'team' and status in ('todo','doing') for update;
  if not found or exists (select from public.fm_group_task_assignments where task_id = p_task_id) then
    raise sqlstate 'PT409' using message = 'task no longer available';
  end if;
end $$;

create function public.fm_group_request_options(p_group_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('task_id', t.id, 'user_ids', array(
      select m.user_id from public.fm_group_memberships m
      where m.group_id = p_group_id and m.status = 'active' and not exists (
        select from public.fm_group_task_requests r
        where r.group_id = p_group_id and r.task_id = t.id and r.user_id = m.user_id and r.status = 'declined'
      ) order by m.user_id
    )) order by t.id), '[]'::jsonb)
    from public.fm_group_tasks t
    where t.group_id = p_group_id and t.scope = 'team' and t.status in ('todo','doing')
      and not exists (select from public.fm_group_task_assignments a where a.task_id = t.id)
      and exists (select from public.fm_group_task_requests r
        where r.group_id = p_group_id and r.task_id = t.id and r.status = 'declined')
  );
end $$;

create function public.fm_group_request_task(p_group_id uuid, p_task_id uuid, p_user_id uuid, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := fm_private.group_user_id();
begin
  perform fm_private.lock_request_task(p_group_id, p_task_id);
  perform from public.fm_group_memberships where group_id = p_group_id and user_id = p_user_id
    and status = 'active' for share;
  if not found then raise sqlstate 'PT409' using message = 'recipient unavailable'; end if;
  if exists (select from public.fm_group_task_requests
      where group_id = p_group_id and task_id = p_task_id and user_id = p_user_id and status = 'declined')
    then raise sqlstate 'PT409' using message = 'recipient unavailable'; end if;
  insert into public.fm_group_task_requests(id, group_id, task_id, requested_by, user_id)
    values (p_request_id, p_group_id, p_task_id, actor, p_user_id) on conflict do nothing;
  if not found and not exists (
    select from public.fm_group_task_requests where id = p_request_id and group_id = p_group_id
      and task_id = p_task_id and requested_by = actor and user_id = p_user_id and status = 'pending'
  ) then raise sqlstate 'PT409' using message = 'request changed'; end if;
  return p_request_id;
end $$;

create function public.fm_group_resolve_task_request(p_group_id uuid, p_task_id uuid, p_request_id uuid, p_status text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  req public.fm_group_task_requests;
begin
  perform fm_private.lock_request_task(p_group_id, p_task_id);
  if p_status is null or p_status not in ('accepted','declined','withdrawn') then raise check_violation; end if;
  select * into req from public.fm_group_task_requests where id = p_request_id and group_id = p_group_id
    and task_id = p_task_id and status = 'pending' for update;
  if not found then raise sqlstate 'PT409' using message = 'request changed'; end if;
  if actor is distinct from (case when p_status = 'withdrawn' then req.requested_by else req.user_id end) then
    raise insufficient_privilege;
  end if;
  update public.fm_group_task_requests set status = p_status, resolved_at = now() where id = req.id;
  if p_status = 'accepted' then
    perform public.fm_group_assign_task(p_group_id, p_task_id, actor, true);
  end if;
  return p_status;
end $$;

create function fm_private.cancel_task_requests() returns trigger
language plpgsql security definer set search_path = '' as $$
declare task uuid;
begin
  if tg_table_name = 'fm_group_task_assignments' then
    task := new.task_id;
    perform pg_advisory_xact_lock(hashtextextended('fm_group_assign_task:' || new.team_group_id::text || ':' || task::text, 0));
  else
    task := new.id;
  end if;
  update public.fm_group_task_requests set status = 'superseded', resolved_at = now()
    where task_id = task and status = 'pending';
  return new;
end $$;
create trigger fm_group_cancel_request_on_assignment before insert on public.fm_group_task_assignments
  for each row when (new.team_group_id is not null) execute function fm_private.cancel_task_requests();
create trigger fm_group_cancel_request_on_edit after update on public.fm_group_tasks for each row
  when ((old.title, old.type_id, old.status, old.start_at, old.due_at) is distinct from
        (new.title, new.type_id, new.status, new.start_at, new.due_at)) execute function fm_private.cancel_task_requests();

create function fm_private.cancel_member_requests() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_group_task_requests set status = 'superseded', resolved_at = now()
    where group_id = old.group_id and status = 'pending' and old.user_id in (requested_by, user_id);
  return new;
end $$;
create trigger fm_group_cancel_member_requests after update of status on public.fm_group_memberships
  for each row when (old.status = 'active' and new.status <> 'active') execute function fm_private.cancel_member_requests();

revoke all on function fm_private.lock_request_task(uuid, uuid), fm_private.cancel_task_requests(),
  fm_private.cancel_member_requests() from public, anon, authenticated;
revoke all on function public.fm_group_request_options(uuid), public.fm_group_request_task(uuid, uuid, uuid, uuid),
  public.fm_group_resolve_task_request(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fm_group_request_options(uuid), public.fm_group_request_task(uuid, uuid, uuid, uuid),
  public.fm_group_resolve_task_request(uuid, uuid, uuid, text) to authenticated;

commit;
