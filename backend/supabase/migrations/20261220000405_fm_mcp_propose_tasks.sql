begin;

create function fm_private.mcp_title_match(u uuid, proposed text, hashes text[]) returns uuid
language sql stable set search_path = '' as $$
  with vectors as materialized (
    select v.text_hash, coalesce(q.embedding, t.embedding) embedding
    from fm_private.mcp_title_sources(u, 'sarashina3-embedding') v
    left join public.fm_query_embeddings q on q.user_id = u and q.id = v.query_id
    left join public.fm_task_embeddings t on t.user_id = u and t.task_id = v.task_id
    where cardinality(hashes) > 0 and v.text_hash = any(hashes)
  ), needle as (
    select fm_private.mcp_title_key(proposed) name, q.embedding
    from (select fm_private.task_query_hash(proposed) h) s
    left join vectors q on q.text_hash = s.h
  ), scores as materialized (
    select t.id, t.status, t.created_at, fm_private.mcp_title_key(t.title) = n.name exact,
      fm_private.mcp_similarity(n.name, fm_private.mcp_title_key(t.title), n.embedding, q.embedding) score,
      case when n.embedding is not null and q.embedding is not null then 0.90::real else 0.80::float8 end threshold
    from public.fm_tasks t cross join needle n
    left join vectors q on q.text_hash = fm_private.task_query_hash(t.title)
    where t.user_id = u and t.status in ('open','inbox')
  )
  select id from scores where exact or score >= threshold
    order by exact desc, score desc, (status = 'open') desc, created_at, id limit 1
$$;

create function public.fm_mcp_propose_tasks(p_token_hash text, p_candidates jsonb, p_queries jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  available int;
  hashes text[];
  item jsonb;
  origin jsonb;
  title text;
  due_at timestamptz;
  ref text;
  task uuid;
  outcome text;
  results jsonb := '[]';
begin
  if jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates) not between 1 and 10
    then raise invalid_parameter_value; end if;
  available := fm_private.mcp_remaining(g.user_id, 'inbox');
  hashes := fm_private.mcp_cache_queries(g.user_id, p_candidates, p_queries);
  for item in select value from jsonb_array_elements(p_candidates) loop
    begin
      origin := item->'origin';
      title := item->>'title';
      ref := item->>'reference_hash';
      if jsonb_typeof(item->'title') is distinct from 'string' or not fm_private.mcp_text_ok(title, 120)
        or fm_private.mcp_title_key(title) = ''
        or jsonb_typeof(origin->'kind') is distinct from 'string'
        or jsonb_typeof(origin->'label') is distinct from 'string'
        or not fm_private.mcp_material_ok(origin->>'label', 80)
        or origin->>'kind' not in ('mail','chat','calendar','document','other')
        or (origin ? 'url' and (jsonb_typeof(origin->'url') <> 'string' or not fm_private.mcp_url_ok(origin->>'url')))
        or (origin ? 'excerpt' and (jsonb_typeof(origin->'excerpt') <> 'string' or char_length(origin->>'excerpt') > 300))
        or (item ? 'reference_hash' and (jsonb_typeof(item->'reference_hash') <> 'string' or ref !~ '^[0-9a-f]{64}$'))
        or (item ? 'due_at' and (jsonb_typeof(item->'due_at') <> 'string'
          or item->>'due_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[-+][0-9]{2}:[0-9]{2})$'))
        then raise invalid_parameter_value; end if;
      due_at := (item->>'due_at')::timestamptz;
      select r.task_id into task from fm_private.mcp_task_refs r
        where r.user_id = g.user_id and r.client_id = g.client_id and r.reference_hash = ref;
      if task is null then task := fm_private.mcp_title_match(g.user_id, title, hashes); end if;
      if task is not null then
        outcome := 'duplicate';
      elsif available = 0 then
        results := results || jsonb_build_object('status', 'limit');
        continue;
      else
        task := fm_private.mcp_inbox_task(g.user_id, title, due_at);
        insert into public.fm_task_origins(task_id, kind, label, excerpt, url)
          values (task, origin->>'kind', origin->>'label',
            case when fm_private.mcp_material_ok(origin->>'excerpt', 300) then origin->>'excerpt' end, origin->>'url');
        outcome := 'created';
        available := available - 1;
      end if;
      if ref is not null then
        insert into fm_private.mcp_task_refs(user_id, client_id, reference_hash, task_id)
          values (g.user_id, g.client_id, ref, task) on conflict do nothing;
      end if;
      results := results || jsonb_build_object('status', outcome, 'id', task);
    exception when data_exception or check_violation then
      results := results || jsonb_build_object('status', 'invalid');
    end;
  end loop;
  return results;
end
$$;

revoke all on function fm_private.mcp_title_match(uuid,text,text[]), public.fm_mcp_propose_tasks(text,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.fm_mcp_propose_tasks(text,jsonb,jsonb) to anon, authenticated;
commit;
