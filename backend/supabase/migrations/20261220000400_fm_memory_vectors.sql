begin;
set local lock_timeout = '2s';

create extension if not exists vector with schema extensions;

drop function public.fm_missing_memory_embeddings(uuid, text, int, int);
drop function public.fm_save_memory_embedding(uuid, text, text, real[]);
drop function public.fm_search_call_memories(uuid[], text, int);
drop trigger fm_invalidate_memory_embedding on public.fm_memories;
drop function fm_private.invalidate_memory_embedding();

alter table public.fm_memory_embeddings drop constraint fm_memory_embeddings_embedding_check,
  alter column embedding type extensions.vector(1536) using embedding::extensions.vector(1536);
alter table public.fm_memory_embeddings alter column embedding set storage plain;
alter table public.fm_query_embeddings drop constraint fm_query_embeddings_embedding_check,
  alter column embedding type extensions.vector(1536) using embedding::extensions.vector(1536);

-- コサイン距離を定義できないキャッシュと、元の行に対応しないキャッシュは再利用しない。
delete from public.fm_memory_embeddings e where extensions.vector_norm(e.embedding) = 0
  or not exists (select from public.fm_memories m where m.id = e.memory_id and m.user_id = e.user_id and m.kind = 'long');
delete from public.fm_query_embeddings where extensions.vector_norm(embedding) = 0;
alter table public.fm_memory_embeddings add check (extensions.vector_norm(embedding) > 0),
  add unique (user_id, memory_id);
alter table public.fm_query_embeddings add check (extensions.vector_norm(embedding) > 0);
drop policy fm_memory_embeddings_own on public.fm_memory_embeddings;
create policy fm_memory_embeddings_own on public.fm_memory_embeddings for select to authenticated
  using (user_id = (select auth.uid()));
alter policy fm_query_embeddings_own on public.fm_query_embeddings with check (
  user_id = (select auth.uid()) and exists (
    select from public.fm_profiles p where p.user_id = (select auth.uid())
      and p.ai_consent_version = 'ai-v2' and p.ai_consent_at is not null
  )
);

create table public.fm_task_embeddings (
  task_id uuid primary key references public.fm_tasks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  model text not null,
  embedding extensions.vector(1536) not null check (extensions.vector_norm(embedding) > 0),
  updated_at timestamptz not null default clock_timestamp(),
  ranked_at timestamptz,
  rank_due_at timestamptz default now(),
  rank_ticket uuid unique,
  candidate_hash bytea,
  unique (user_id, task_id)
);
create index fm_task_embeddings_due on public.fm_task_embeddings(rank_due_at) where rank_due_at is not null;

create table public.fm_task_memory_links (
  user_id uuid not null,
  task_id uuid not null,
  memory_id uuid not null,
  position int not null check (position between 1 and 5),
  score int not null check (score between 1 and 100),
  primary key (task_id, memory_id),
  unique (task_id, position),
  foreign key (user_id, task_id) references public.fm_task_embeddings(user_id, task_id) on delete cascade,
  foreign key (user_id, memory_id) references public.fm_memory_embeddings(user_id, memory_id) on delete cascade
);
create index fm_task_memory_links_memory on public.fm_task_memory_links(user_id, memory_id);
alter table public.fm_task_embeddings enable row level security;
alter table public.fm_task_memory_links enable row level security;
create policy fm_task_embeddings_own on public.fm_task_embeddings for select to authenticated
  using (user_id = (select auth.uid()));
create policy fm_task_memory_links_own on public.fm_task_memory_links for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.fm_memory_embeddings, public.fm_task_embeddings, public.fm_task_memory_links
  from public, anon, authenticated, service_role;
grant select on public.fm_memory_embeddings, public.fm_task_memory_links to authenticated;
grant select (user_id, task_id, model, embedding, updated_at, ranked_at) on public.fm_task_embeddings to authenticated;

-- 本文は複製しない。再取得のたびに ticket を発行し、失敗や Worker の中断は ready_at 以降に回収する。
create table fm_private.embedding_jobs (
  kind text not null check (kind in ('memory','task')),
  item_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  ready_at timestamptz not null default now(),
  ticket uuid unique,
  primary key (kind, item_id)
);
create index embedding_jobs_due on fm_private.embedding_jobs(ready_at);
create index embedding_jobs_owner on fm_private.embedding_jobs(user_id, ready_at);
alter table fm_private.embedding_jobs enable row level security;
revoke all on fm_private.embedding_jobs from public, anon, authenticated, service_role;

create function fm_private.queue_memory_embedding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.id, old.user_id, old.kind, old.body, old.context_kind, old.context)
    is not distinct from (new.id, new.user_id, new.kind, new.body, new.context_kind, new.context) then return null; end if;
  if tg_op <> 'INSERT' then
    delete from fm_private.embedding_jobs where kind = 'memory' and item_id = old.id;
    delete from public.fm_memory_embeddings where memory_id = old.id;
  end if;
  if tg_op <> 'DELETE' and new.kind = 'long' then
    insert into fm_private.embedding_jobs(kind, item_id, user_id) values ('memory', new.id, new.user_id);
  end if;
  return null;
end $$;
create trigger fm_queue_memory_embedding after insert or update or delete on public.fm_memories
  for each row execute function fm_private.queue_memory_embedding();

create function fm_private.queue_task_embedding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.id, old.user_id, old.title, old.goal, old.status <> 'done' and old.completed_at is null)
    is not distinct from (new.id, new.user_id, new.title, new.goal, new.status <> 'done' and new.completed_at is null)
    then return null; end if;
  if tg_op <> 'INSERT' then
    delete from fm_private.embedding_jobs where kind = 'task' and item_id = old.id;
    delete from public.fm_task_embeddings where task_id = old.id;
  end if;
  if tg_op <> 'DELETE' and new.status in ('open','inbox') and new.completed_at is null then
    insert into fm_private.embedding_jobs(kind, item_id, user_id) values ('task', new.id, new.user_id);
  end if;
  return null;
end $$;
create trigger fm_queue_task_embedding after insert or update or delete on public.fm_tasks
  for each row execute function fm_private.queue_task_embedding();

-- 変更した記憶とのリンクは外部キーで消える。新しい候補の採点中も他の有効なリンクは読める。
create function fm_private.refresh_memory_ranks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform from public.fm_task_embeddings where user_id = coalesce(new.user_id, old.user_id)
    order by task_id for update;
  update public.fm_task_embeddings set rank_due_at = now(), rank_ticket = null
    where user_id = coalesce(new.user_id, old.user_id) and (rank_due_at is null or rank_ticket is not null);
  return null;
end $$;
create trigger fm_refresh_memory_ranks after insert or update or delete on public.fm_memory_embeddings
  for each row execute function fm_private.refresh_memory_ranks();
revoke all on function fm_private.queue_memory_embedding(), fm_private.queue_task_embedding(),
  fm_private.refresh_memory_ranks() from public, anon, authenticated, service_role;

insert into fm_private.embedding_jobs(kind, item_id, user_id)
  select 'memory', m.id, m.user_id from public.fm_memories m where m.kind = 'long' and not exists (
    select from public.fm_memory_embeddings e where e.memory_id = m.id and e.model = 'sarashina3-embedding'
  )
  union all
  select 'task', t.id, t.user_id from public.fm_tasks t where t.status in ('open','inbox') and t.completed_at is null;

commit;
