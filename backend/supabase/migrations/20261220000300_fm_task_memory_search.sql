begin;

-- 進め方の好みもタスクの分解で類似検索できるよう、埋め込みの対象を事実と進め方に広げる。場所と時間帯は対象外のまま。
drop policy fm_memory_embeddings_own on public.fm_memory_embeddings;
create policy fm_memory_embeddings_own on public.fm_memory_embeddings for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.fm_memories m where m.id = memory_id and m.user_id = (select auth.uid())
      and m.kind = 'long' and coalesce(m.context_kind, 'fact') in ('fact', 'way')
  ));

create or replace function public.fm_missing_memory_embeddings(p_call_id uuid, p_model text, p_offset int, p_limit int)
returns table(id uuid, body text)
language sql stable security invoker set search_path = '' as $$
  select m.id, m.body from public.fm_memories m
  where m.user_id = (select auth.uid()) and m.kind = 'long' and coalesce(m.context_kind, 'fact') in ('fact', 'way')
    and not exists (select 1 from public.fm_memory_embeddings e where e.memory_id = m.id and e.model = p_model)
  order by (m.call_id is not distinct from p_call_id) desc, m.created_at desc, m.id
  limit greatest(p_limit, 0) offset greatest(p_offset, 0)
$$;

create or replace function public.fm_save_memory_embedding(p_memory_id uuid, p_body_hash text, p_model text, p_embedding real[])
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.fm_memories m
    where m.id = p_memory_id and m.user_id = auth.uid() and m.kind = 'long'
      and coalesce(m.context_kind, 'fact') in ('fact', 'way')
      and encode(sha256(convert_to(m.body, 'UTF8')), 'hex') = p_body_hash
    for update;
  if not found then return false; end if;
  insert into public.fm_memory_embeddings(memory_id, model, embedding)
    values (p_memory_id, p_model, p_embedding)
    on conflict (memory_id) do update set model = excluded.model, embedding = excluded.embedding, updated_at = now();
  return true;
end
$$;

-- 通話は p_kinds を省いて事実だけを引く。タスクの分解は進め方も指定する。
drop function public.fm_search_call_memories(uuid[], text, int);
create function public.fm_search_call_memories(
  p_query_ids uuid[], p_model text, p_limit int, p_kinds text[] default array['fact']
) returns setof public.fm_memories language sql stable security invoker set search_path = '' as $$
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
  where m.user_id = (select auth.uid()) and m.kind = 'long'
    and coalesce(m.context_kind, 'fact') in ('fact', 'way') and coalesce(m.context_kind, 'fact') = any(p_kinds)
  order by s.score desc, m.created_at desc, m.id
  limit greatest(p_limit, 0)
$$;

revoke all on function public.fm_search_call_memories(uuid[], text, int, text[]) from public, anon;
grant execute on function public.fm_search_call_memories(uuid[], text, int, text[]) to authenticated;

commit;
