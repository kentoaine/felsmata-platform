begin;

-- MCP は auth.uid() を持たない。挿入された行の本人ごとに、通話検索と同じ128件に絞る。
create or replace function fm_private.trim_query_embeddings() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  u uuid;
begin
  for u in select distinct user_id from inserted order by user_id loop
    perform pg_advisory_xact_lock(hashtext('fm_query_embeddings'), hashtext(u::text));
    delete from public.fm_query_embeddings where id in (
      select id from public.fm_query_embeddings where user_id = u order by used_at desc, id offset 128
    );
  end loop;
  return null;
end
$$;
drop trigger fm_trim_query_embeddings on public.fm_query_embeddings;
create trigger fm_trim_query_embeddings after insert on public.fm_query_embeddings
  referencing new table as inserted for each statement execute function fm_private.trim_query_embeddings();

-- task-actions.titleKey と同じ NFKC と空白の整理をしてから、通話検索のキャッシュを引く。
create function fm_private.task_query_hash(p_title text) returns text
language sql immutable strict set search_path = '' as $$
  select encode(sha256(convert_to(btrim(regexp_replace(normalize(p_title, NFKC),
    U&'[[:space:]\0085\1680\2028\2029\feff]+', ' ', 'g')), 'UTF8')), 'hex')
$$;

create function fm_private.mcp_title_key(p_title text) returns text
language sql immutable strict set search_path = '' as $$
  select lower(regexp_replace(normalize(p_title, NFKC), U&'[[:space:][:cntrl:]、。,.!?\200b-\200f\202a-\202e\2060-\206f\feff]+', '', 'g'))
$$;

-- 2文字ずつの重なりを出現回数込みの Dice 係数で比較する。
create function fm_private.mcp_overlap(a text, b text) returns float8
language sql immutable strict set search_path = '' as $$
  with names as (
    select regexp_replace(a, 'の?(発表|プレゼン(テーション)?)(用)?の?資料|の?スライド', 'スライド', 'g') x,
           regexp_replace(b, 'の?(発表|プレゼン(テーション)?)(用)?の?資料|の?スライド', 'スライド', 'g') y
  )
  select case when x = y then 1
    when least(length(x), length(y)) < 4 then 0
    else 2.0 * (select count(*) from (
      select substr(x, i, 2) from generate_series(1, length(x) - 1) i
      intersect all
      select substr(y, j, 2) from generate_series(1, length(y) - 1) j
    ) shared) / (length(x) + length(y) - 2) end
  from names
$$;

create function fm_private.mcp_similarity(a text, b text, x real[], y real[]) returns float8
language sql immutable set search_path = '' as $$
  select case when a = b then 1
    when btrim(regexp_replace(a, '[^0-9]+', ' ', 'g')) <> btrim(regexp_replace(b, '[^0-9]+', ' ', 'g')) then 0
    when x is not null and y is not null then (
      select sum(pair.x::float8 * pair.y) from (select unnest(x) x, unnest(y) y) pair
    )
    else fm_private.mcp_overlap(a, b) end
$$;

create function public.fm_mcp_proposal_context(p_token_hash text, p_model text, p_titles text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  consent timestamptz;
begin
  if p_model is distinct from 'sarashina3-embedding' or coalesce(cardinality(p_titles), 0) not between 1 and 10
    or exists (select from unnest(p_titles) title where not fm_private.mcp_text_ok(title, 120)) then return null; end if;
  select ai_consent_at into consent from public.fm_profiles where user_id = u and ai_consent_version = 'ai-v2';
  if consent is null or (select count(*) from fm_private.mcp_writes where user_id = u
    and action = 'inbox' and written_at > now() - interval '24 hours') >= 20 then return null; end if;
  return (
    with active as (
      select t.title, fm_private.task_query_hash(t.title) h, max(t.updated_at) changed
      from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and fm_private.mcp_material_ok(t.title, 120)
      group by t.title
    ), ready as (
      select a.title, a.h, a.changed, q.id from active a left join public.fm_query_embeddings q
        on q.user_id = u and q.model = p_model and q.text_hash = a.h
    ), missing as (
      select title, h from ready where id is null
      order by (select max(fm_private.mcp_overlap(fm_private.mcp_title_key(ready.title), fm_private.mcp_title_key(p)))
                from unnest(p_titles) p) desc, changed desc, h limit 16
    ), titles as (
      select title, h from missing
      union all
      (select title, h from ready where id is not null order by changed desc, h limit 118 - (select count(*) from missing))
    )
    select jsonb_build_object('ai_consent_version', 'ai-v2', 'ai_consent_at', consent,
      'titles', array(select title from titles),
      'cached', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'text_hash', e.text_hash))
        from public.fm_query_embeddings e where e.user_id = u and e.model = p_model and e.text_hash in (
          select h from titles union all select fm_private.task_query_hash(title) from unnest(p_titles) title
        )), '[]'::jsonb))
  );
end
$$;

-- 入力と現在のタスクに対応し、同意が続いている問いだけを照合に使う。ベクトルは MCP に返さない。
create function fm_private.mcp_cache_queries(u uuid, candidates jsonb, queries jsonb) returns text[]
language plpgsql security invoker set search_path = '' as $$
declare
  hashes text[];
  model_name text := queries->>'model';
begin
  if model_name is distinct from 'sarashina3-embedding' then return '{}'; end if;
  perform from public.fm_profiles where user_id = u and ai_consent_version = 'ai-v2' and ai_consent_at is not null for share;
  if not found then return '{}'; end if;
  select array_agg(distinct h) into hashes from jsonb_array_elements_text(queries->'hashes') h
    where h in (select fm_private.task_query_hash(t.title) from public.fm_tasks t
                  where t.user_id = u and t.status in ('open', 'inbox') and fm_private.mcp_material_ok(t.title, 120)
                union all select fm_private.task_query_hash(c->>'title') from jsonb_array_elements(candidates) c
                  where fm_private.mcp_material_ok(c->>'title', 120));
  if cardinality(hashes) > 128 then raise invalid_parameter_value; end if;
  update public.fm_query_embeddings set used_at = clock_timestamp()
    where user_id = u and model = model_name and text_hash = any(hashes);
  insert into public.fm_query_embeddings(user_id, model, text_hash, embedding, used_at)
    select u, model_name, q.text_hash, q.embedding, clock_timestamp()
    from jsonb_to_recordset(queries->'values') as q(text_hash text, embedding real[])
    where q.text_hash = any(hashes) and cardinality(q.embedding) = 1536
      and abs((select sum(x::float8 * x) from unnest(q.embedding) x) - 1) < 0.0001
    on conflict (user_id, text_hash, model) do nothing;
  return hashes;
end
$$;

revoke all on function fm_private.task_query_hash(text), fm_private.mcp_title_key(text),
  fm_private.mcp_overlap(text,text), fm_private.mcp_similarity(text,text,real[],real[]),
  fm_private.mcp_cache_queries(uuid,jsonb,jsonb), public.fm_mcp_proposal_context(text,text,text[])
  from public, anon, authenticated;
grant execute on function public.fm_mcp_proposal_context(text,text,text[]) to anon, authenticated;
commit;
