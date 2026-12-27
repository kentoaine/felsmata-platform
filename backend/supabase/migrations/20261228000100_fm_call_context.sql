begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_calls add column summary_from_approval boolean not null default false;
alter table public.fm_tasks add column no_deadline_confirmed boolean not null default false;

create function fm_private.clear_no_deadline() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.no_deadline_confirmed := false;
  return new;
end
$$;
revoke all on function fm_private.clear_no_deadline() from public, anon, authenticated;

create trigger fm_clear_no_deadline before insert or update of due_at, no_deadline_confirmed on public.fm_tasks
  for each row when (new.due_at is not null and new.no_deadline_confirmed)
  execute function fm_private.clear_no_deadline();

create function fm_private.review_no_deadline() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid := case when new.item_group = 'task' then new.id else (new.detail->>'taskId')::uuid end;
begin
  if old.detail is distinct from new.detail or old.call_id <> new.call_id or old.item_group <> new.item_group
    or new.item_group not in ('plan','task') or new.detail->>'dueAt' is not null or new.detail->>'intake' = 'drop'
    or not (new.detail->'noDeadline' ? 'previousDueAt')
    or not exists (select from public.fm_calls where id = new.call_id and user_id = auth.uid()) then
    raise sqlstate 'PT409' using message = 'review changed';
  end if;
  update public.fm_tasks set due_at = null, no_deadline_confirmed = true
    where id = task and user_id = auth.uid() and status in ('open','inbox')
      and due_at is not distinct from (new.detail #>> '{noDeadline,previousDueAt}')::timestamptz;
  if not found then raise sqlstate 'PT409' using message = 'deadline changed'; end if;
  return null;
end
$$;
revoke all on function fm_private.review_no_deadline() from public, anon, authenticated;

create trigger fm_review_no_deadline after update of accepted on public.fm_call_items
  for each row when (new.accepted and old.accepted is distinct from true and new.detail ? 'noDeadline')
  execute function fm_private.review_no_deadline();

commit;
