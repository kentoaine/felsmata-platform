create table public.fm_captures (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  capture_id uuid not null,
  primary key (user_id, capture_id)
);

alter table public.fm_captures enable row level security;
revoke all on public.fm_captures from anon, authenticated;
grant select, insert on public.fm_captures to authenticated;
create policy fm_captures_own on public.fm_captures for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- 抽出0件も含め、処理済みの記録と Inbox への登録を一緒に確定する。
create function public.fm_save_capture(p_capture_id uuid, p_tasks jsonb, p_steps jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.fm_captures (capture_id) values (p_capture_id) on conflict do nothing;
  if not found then return false; end if;

  insert into public.fm_tasks (id, title, due_at, status, source)
    select t.id, t.title, t.due_at, 'inbox', 'watch'
    from jsonb_to_recordset(p_tasks) as t(id uuid, title text, due_at timestamptz);

  insert into public.fm_task_steps (task_id, title, minutes, position)
    select s.task_id, s.title, s.minutes, s.position
    from jsonb_to_recordset(p_steps) as s(task_id uuid, title text, minutes int, position int)
    join public.fm_tasks t on t.id = s.task_id and t.source = 'watch';
  return true;
end
$$;
revoke all on function public.fm_save_capture(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.fm_save_capture(uuid, jsonb, jsonb) to authenticated;
