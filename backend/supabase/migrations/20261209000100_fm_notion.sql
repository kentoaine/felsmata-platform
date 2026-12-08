-- Notion の公開インテグレーションで取り込む。トークンは Oura と同じく本人の行だけに置き、取り込んだ行には元の ID を残して二重登録を防ぐ。
create table public.fm_notion_tokens (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  access_token text not null,
  refresh_token text,
  bot_id text not null,
  workspace_name text not null default '' check (char_length(workspace_name) <= 100),
  updated_at timestamptz not null default now()
);

alter table public.fm_notion_tokens enable row level security;
revoke all on public.fm_notion_tokens from anon;
grant select, insert, update, delete on public.fm_notion_tokens to authenticated;
create policy fm_notion_tokens_own on public.fm_notion_tokens for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.fm_tasks
  add column external_id text check (external_id is null or char_length(external_id) between 1 and 200);
create unique index fm_tasks_external_id on public.fm_tasks (user_id, external_id) where external_id is not null;
