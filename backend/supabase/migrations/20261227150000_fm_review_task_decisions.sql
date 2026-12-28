-- 通話の確認で本人が承認した候補の採否と、新しいタスクのプロジェクトを、承認と同じ取引で反映する。
-- 行を消すのは、本人が確認画面で見送りを承認した、まだ受信箱（inbox）にある本人の候補だけ。
-- 引き受けたあとのタスク（open と done）は消さない。列や型の変更はない。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.review_task_decision() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  intake text := new.detail->>'intake';
  task uuid := (new.detail->>'taskId')::uuid;
begin
  if old.detail is distinct from new.detail or old.call_id <> new.call_id or old.item_group <> new.item_group
    or not exists (select from public.fm_calls where id = new.call_id and user_id = auth.uid()) then
    raise sqlstate 'PT409' using message = 'review changed';
  end if;

  if new.item_group = 'task' then
    -- 反映の API は、新しいタスクを確認項目と同じ ID で作る。
    update public.fm_tasks set project = new.detail->>'project' where id = new.id and user_id = auth.uid();
    if not found then raise sqlstate 'PT409' using message = 'task missing'; end if;
    return null;
  end if;

  if intake = 'drop' then
    delete from public.fm_tasks where id = task and user_id = auth.uid() and status = 'inbox';
    return null;
  end if;

  if intake is distinct from 'adopt' or new.item_group <> 'plan' then
    raise sqlstate 'PT409' using message = 'invalid decision';
  end if;
  -- 別の画面で先に引き受けていたら、通話で決まったことだけを足す。
  update public.fm_tasks set status = 'open', completed_at = null,
      decompose_failed = case when status = 'inbox' then true else decompose_failed end,
      due_at = coalesce((new.detail->>'dueAt')::timestamptz, due_at),
      planned_at = coalesce((new.detail->>'startAt')::timestamptz, planned_at),
      project = coalesce(new.detail->>'project', project)
    where id = task and user_id = auth.uid() and status in ('inbox', 'open');
  if not found then raise sqlstate 'PT409' using message = 'candidate changed'; end if;
  return null;
end
$$;
revoke all on function fm_private.review_task_decision() from public, anon, authenticated;

create trigger fm_review_task_decision after update of accepted on public.fm_call_items
  for each row when (new.accepted and old.accepted is distinct from true
    and (new.detail ? 'intake' or (new.item_group = 'task' and new.detail ? 'project')))
  execute function fm_private.review_task_decision();
commit;
