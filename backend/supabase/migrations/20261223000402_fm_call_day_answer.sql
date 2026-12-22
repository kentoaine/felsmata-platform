begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_calls add column day_question jsonb
  check (day_question is null or (jsonb_typeof(day_question) = 'object' and day_question ? 'id'));

-- 通話後の承認と計画への反映は一緒に確定する。
create function fm_private.review_day_answer() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  reply jsonb := new.detail->'dayAnswer';
begin
  if old.accepted is not null or new.item_group <> 'plan' or old.detail is distinct from new.detail
    or not exists (select from public.fm_calls
      where id = new.call_id and user_id = auth.uid() and day_question->>'id' = reply->>'id' for update)
    then raise sqlstate 'PT409' using message = 'call answer changed'; end if;

  if new.accepted and public.fm_answer_day_question(reply->>'id', reply->>'hash', reply->'effect') = 'conflict'
    then raise sqlstate 'PT409' using message = 'question changed'; end if;
  update public.fm_calls set day_question = null where id = new.call_id and user_id = auth.uid();
  return new;
end
$$;
revoke all on function fm_private.review_day_answer() from public, anon, authenticated;
create trigger fm_review_day_answer after update of accepted on public.fm_call_items
  for each row when (new.detail ? 'dayAnswer' and new.accepted is distinct from old.accepted)
  execute function fm_private.review_day_answer();
commit;
