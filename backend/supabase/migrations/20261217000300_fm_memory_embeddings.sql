create table public.fm_memory_embeddings (
  memory_id uuid primary key references public.fm_memories(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  model text not null,
  embedding real[] not null check (cardinality(embedding) = 1536 and array_ndims(embedding) = 1
    and array_position(embedding, null) is null and '-Infinity'::real < all(embedding) and 'Infinity'::real > all(embedding)),
  updated_at timestamptz not null default now()
);
create index fm_memory_embeddings_user on public.fm_memory_embeddings(user_id, model);

create table public.fm_query_embeddings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  text_hash text not null check (text_hash ~ '^[0-9a-f]{64}$'),
  model text not null,
  embedding real[] not null check (cardinality(embedding) = 1536 and array_ndims(embedding) = 1
    and array_position(embedding, null) is null and '-Infinity'::real < all(embedding) and 'Infinity'::real > all(embedding)),
  used_at timestamptz not null default now(),
  unique (user_id, text_hash, model)
);

alter table public.fm_memory_embeddings enable row level security;
alter table public.fm_query_embeddings enable row level security;
revoke all on public.fm_memory_embeddings, public.fm_query_embeddings from public, anon, authenticated;
grant select, insert, update, delete on public.fm_memory_embeddings, public.fm_query_embeddings to authenticated;
create policy fm_memory_embeddings_own on public.fm_memory_embeddings for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.fm_memories m where m.id = memory_id and m.user_id = (select auth.uid())
      and m.kind = 'long' and coalesce(m.context_kind, 'fact') = 'fact'
  ));
create policy fm_query_embeddings_own on public.fm_query_embeddings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create function fm_private.invalidate_memory_embedding() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.fm_memory_embeddings where memory_id = old.id;
  return new;
end
$$;
create trigger fm_invalidate_memory_embedding after update of body, kind, context_kind on public.fm_memories
  for each row when (old.body is distinct from new.body or old.kind is distinct from new.kind
    or old.context_kind is distinct from new.context_kind) execute function fm_private.invalidate_memory_embedding();

create function fm_private.trim_query_embeddings() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('fm_query_embeddings'), hashtext(auth.uid()::text));
  delete from public.fm_query_embeddings where id in (
    select id from public.fm_query_embeddings where user_id = (select auth.uid())
    order by used_at desc, id offset 128
  );
  return null;
end
$$;
create trigger fm_trim_query_embeddings after insert on public.fm_query_embeddings
  for each statement execute function fm_private.trim_query_embeddings();
revoke all on function fm_private.invalidate_memory_embedding(), fm_private.trim_query_embeddings() from public, anon, authenticated;

create function public.fm_missing_memory_embeddings(p_call_id uuid, p_model text, p_offset int, p_limit int)
returns table(id uuid, body text)
language sql stable security invoker set search_path = '' as $$
  select m.id, m.body from public.fm_memories m
  where m.user_id = (select auth.uid()) and m.kind = 'long' and coalesce(m.context_kind, 'fact') = 'fact'
    and not exists (select 1 from public.fm_memory_embeddings e where e.memory_id = m.id and e.model = p_model)
  order by (m.call_id is not distinct from p_call_id) desc, m.created_at desc, m.id
  limit greatest(p_limit, 0) offset greatest(p_offset, 0)
$$;

create function public.fm_save_memory_embedding(p_memory_id uuid, p_body_hash text, p_model text, p_embedding real[])
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.fm_memories m
    where m.id = p_memory_id and m.user_id = auth.uid() and m.kind = 'long' and coalesce(m.context_kind, 'fact') = 'fact'
      and encode(sha256(convert_to(m.body, 'UTF8')), 'hex') = p_body_hash
    for update;
  if not found then return false; end if;
  insert into public.fm_memory_embeddings(memory_id, model, embedding)
    values (p_memory_id, p_model, p_embedding)
    on conflict (memory_id) do update set model = excluded.model, embedding = excluded.embedding, updated_at = now();
  return true;
end
$$;

create function public.fm_search_call_memories(p_query_ids uuid[], p_model text, p_limit int)
returns setof public.fm_memories language sql stable security invoker set search_path = '' as $$
  with scores as (
    select e.memory_id, max((
      select sum(pair.x::double precision * pair.y)
      from (select unnest(e.embedding) as x, unnest(q.embedding) as y) as pair
    )) as score
    from public.fm_memory_embeddings e
    join public.fm_query_embeddings q on q.user_id = e.user_id and q.model = e.model
    where e.user_id = (select auth.uid()) and e.model = p_model and q.id = any(p_query_ids[1:8])
    group by e.memory_id
  )
  select m.* from scores s join public.fm_memories m on m.id = s.memory_id
  where m.user_id = (select auth.uid()) and m.kind = 'long' and coalesce(m.context_kind, 'fact') = 'fact'
  order by s.score desc, m.created_at desc, m.id
  limit greatest(p_limit, 0)
$$;

revoke all on function public.fm_missing_memory_embeddings(uuid, text, int, int),
  public.fm_save_memory_embedding(uuid, text, text, real[]),
  public.fm_search_call_memories(uuid[], text, int) from public, anon;
grant execute on function public.fm_missing_memory_embeddings(uuid, text, int, int),
  public.fm_save_memory_embedding(uuid, text, text, real[]),
  public.fm_search_call_memories(uuid[], text, int) to authenticated;
