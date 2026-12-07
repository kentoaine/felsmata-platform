-- FELSMATA アプリ（作り直し）の土台。旧 felsmata_* テーブルには触らない。
-- 置くのは、タスク・スコア・通話で決まったこと。健康の実測値と通話の文字起こしは置かない。

create extension if not exists pgcrypto with schema extensions;

create table public.fm_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  life_context text not null default '',
  bedtime_minutes int not null default 1440 check (bedtime_minutes between 1200 and 1680),
  wake_minutes int not null default 450 check (wake_minutes between 240 and 720),
  morning_call_minutes int check (morning_call_minutes between 240 and 780),
  evening_call_minutes int check (evening_call_minutes between 1080 and 1560),
  metric_sources jsonb not null default '{"sleep":"oura","hrv":"apple","resting_heart_rate":"apple"}'::jsonb,
  onboarded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.fm_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 24),
  color text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  position int not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table public.fm_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  category_id uuid references public.fm_categories (id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  goal text not null default '',
  due_at timestamptz,
  load text not null default 'normal' check (load in ('light', 'normal', 'heavy')),
  status text not null default 'open' check (status in ('inbox', 'open', 'done')),
  source text not null default 'manual' check (source in ('manual', 'call', 'watch', 'import', 'mcp')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index fm_tasks_user_status on public.fm_tasks (user_id, status, due_at);

create table public.fm_task_steps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  minutes int not null default 25 check (minutes between 5 and 25),
  position int not null default 0,
  done_at timestamptz
);
create index fm_task_steps_task on public.fm_task_steps (task_id, position);

create table public.fm_focus_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  step_id uuid references public.fm_task_steps (id) on delete set null,
  planned_minutes int not null check (planned_minutes between 1 and 25),
  started_at timestamptz not null,
  ended_at timestamptz,
  completed boolean not null default false
);
create index fm_focus_sessions_user on public.fm_focus_sessions (user_id, started_at desc);

create table public.fm_condition_daily (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day date not null,
  score int not null check (score between 0 and 100),
  level text not null check (level in ('low', 'steady', 'good')),
  sleep_score int check (sleep_score between 0 and 100),
  recovery_score int check (recovery_score between 0 and 100),
  schedule_score int check (schedule_score between 0 and 100),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

create table public.fm_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('morning', 'evening', 'checkin', 'manual')),
  conversation_id text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  summary text not null default ''
);
create index fm_calls_user on public.fm_calls (user_id, started_at desc);

create table public.fm_call_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  call_id uuid not null references public.fm_calls (id) on delete cascade,
  item_group text not null check (item_group in ('task', 'plan', 'memory')),
  title text not null check (char_length(title) between 1 and 200),
  detail jsonb not null default '{}'::jsonb,
  accepted boolean,
  created_at timestamptz not null default now()
);
create index fm_call_items_call on public.fm_call_items (call_id);

create table public.fm_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  call_id uuid references public.fm_calls (id) on delete set null,
  kind text not null check (kind in ('short', 'long')),
  body text not null check (char_length(body) between 1 and 400),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create index fm_memories_user on public.fm_memories (user_id, kind, created_at desc);

create table public.fm_prep_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  starts_at timestamptz not null,
  instructions text not null check (char_length(instructions) between 1 and 600),
  status text not null default 'pending' check (status in ('pending', 'claimed', 'done')),
  claimed_by text,
  result text,
  created_at timestamptz not null default now(),
  unique (task_id, starts_at)
);
create index fm_prep_requests_user on public.fm_prep_requests (user_id, status, starts_at);

create table public.fm_oura_tokens (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create table public.fm_mcp_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 40),
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

do $$
declare
  t text;
begin
  foreach t in array array[
    'fm_profiles', 'fm_categories', 'fm_tasks', 'fm_task_steps', 'fm_focus_sessions',
    'fm_condition_daily', 'fm_calls', 'fm_call_items', 'fm_memories', 'fm_prep_requests',
    'fm_oura_tokens', 'fm_mcp_keys'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t || '_own', t
    );
  end loop;
end
$$;
