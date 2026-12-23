begin;

-- 分解のときに AI が作る選択式の質問と、本人の答え。1 タスクに 2 件まで。
-- 答えた質問は answer と closed_at を持ち、答えずに閉じた質問は closed_at だけを持つ。
create table public.fm_task_questions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  position smallint not null check (position between 0 and 1),
  question text not null check (char_length(question) between 1 and 60),
  options jsonb not null check (
    jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 4
    and not jsonb_path_exists(options, '$[*] ? (@.type() != "string")')
  ),
  answer text check (char_length(answer) between 1 and 40),
  closed_at timestamptz,
  asked_call_id uuid references public.fm_calls (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (task_id, position),
  check (answer is null or closed_at is not null)
);
create index fm_task_questions_open on public.fm_task_questions (user_id, created_at) where closed_at is null;
create index fm_task_questions_call on public.fm_task_questions (asked_call_id) where asked_call_id is not null;

alter table public.fm_task_questions enable row level security;
revoke all on public.fm_task_questions from public, anon, authenticated;
grant select, insert, update, delete on public.fm_task_questions to authenticated;
create policy fm_task_questions_own on public.fm_task_questions for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid())
    and exists (select 1 from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid()))
    and (asked_call_id is null
      or exists (select 1 from public.fm_calls c where c.id = asked_call_id and c.user_id = (select auth.uid()))));

commit;
