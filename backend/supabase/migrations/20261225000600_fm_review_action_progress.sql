begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.review_action_progress() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  progress jsonb := new.detail->'actionProgress';
  task uuid := (new.detail->>'taskId')::uuid;
  action uuid := (progress->>'actionId')::uuid;
  revision timestamptz;
begin
  if old.accepted is not null or new.item_group <> 'plan' or old.detail is distinct from new.detail
    or old.call_id <> new.call_id or old.title <> new.title
    or not exists (select 1 from public.fm_calls where id = new.call_id and user_id = auth.uid()) then
    raise sqlstate 'PT409' using message = 'review changed';
  end if;
  if new.accepted is not true then return new; end if;

  select updated_at into revision from public.fm_tasks
    where id = task and user_id = auth.uid() and status = 'open' and title = new.title for update;
  if not found or not exists (
    select 1 from public.fm_task_nodes where task_id = task and id = action
      and is_action and done_at is null and archived_at is null and title = progress->>'actionTitle'
      and to_jsonb(progress_percent) = progress->'previous'
      and (progress->>'percent')::int > progress_percent for update
  ) then raise sqlstate 'PT409' using message = 'action changed'; end if;

  if public.fm_edit_task_node(task, action, revision,
      jsonb_build_object('progress_percent', progress->'percent')) is distinct from true then
    raise sqlstate 'PT409' using message = 'progress changed';
  end if;
  return new;
end
$$;

revoke all on function fm_private.review_action_progress() from public, anon, authenticated;
create trigger fm_review_action_progress after update of accepted on public.fm_call_items
  for each row when ((new.detail ? 'actionProgress' or old.detail ? 'actionProgress')
    and new.accepted is distinct from old.accepted)
  execute function fm_private.review_action_progress();
commit;
