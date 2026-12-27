-- 初回の対話で作る候補だけを24時間60件の別枠にする。既存の候補と作成記録は変更しない。
-- 次の残数確認時に削除するのは、これまでどおり同じ利用者、同じ枠の24時間を過ぎた作成記録だけ。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create or replace function fm_private.mcp_remaining(p_user uuid, p_action text) returns int
language plpgsql security invoker set search_path = '' as $$
declare
  quota int := case when p_action = 'introduction' then 60 else 20 end;
  lock_name text := case when p_action = 'introduction' then 'inbox' else p_action end;
begin
  perform pg_advisory_xact_lock(hashtext('fm_mcp_' || lock_name), hashtext(p_user::text));
  delete from fm_private.mcp_writes where user_id = p_user and action = p_action
    and written_at <= clock_timestamp() - interval '24 hours';
  return (select greatest(0, quota - count(*)::int) from fm_private.mcp_writes
    where user_id = p_user and action = p_action);
end
$$;

create function fm_private.mcp_inbox_task(p_user uuid, p_title text, p_due_at timestamptz, p_action text) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
begin
  insert into fm_private.mcp_writes(user_id, action) values (p_user, p_action);
  insert into public.fm_tasks(user_id, title, due_at, status, source)
    values (p_user, p_title, p_due_at, 'inbox', 'mcp') returning id into task;
  return task;
end
$$;

create or replace function fm_private.mcp_inbox_task(p_user uuid, p_title text, p_due_at timestamptz) returns uuid
language sql security invoker set search_path = '' as $$
  select fm_private.mcp_inbox_task(p_user, p_title, p_due_at, 'inbox')
$$;

create function fm_private.mcp_propose_tasks(p_token_hash text, p_candidates jsonb, p_queries jsonb, p_action text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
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
  available := fm_private.mcp_remaining(g.user_id, p_action);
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
        task := fm_private.mcp_inbox_task(g.user_id, title, due_at, p_action);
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

revoke all on function fm_private.mcp_inbox_task(uuid,text,timestamptz,text),
  fm_private.mcp_propose_tasks(text,jsonb,jsonb,text) from public, anon, authenticated, service_role;

create or replace function public.fm_mcp_propose_tasks(p_token_hash text, p_candidates jsonb, p_queries jsonb default null)
returns jsonb language sql security definer set search_path = '' as $$
  select fm_private.mcp_propose_tasks(p_token_hash, p_candidates, p_queries, 'inbox')
$$;

create or replace function fm_private.dialogue_propose(d fm_private.dialogues, token text, queries jsonb) returns int
language plpgsql security invoker set search_path = '' as $$
declare
  u uuid := (select user_id from public.fm_mcp_grants where id = d.grant_id);
  batch record;
  proposal record;
  item fm_private.dialogue_items%rowtype;
  candidate uuid;
  existing_due date;
  conflict boolean;
  limited int := 0;
begin
  for batch in
    select array_agg(id order by position) ids, jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'title',statement,'due_at',(due_on + time '23:59') at time zone 'Asia/Tokyo',
      'origin',jsonb_build_object('kind','chat','label','初回の対話',
        'excerpt',case when fm_private.dialogue_limit(d.questions) = 12 then evidence end))) order by position) proposals
    from fm_private.dialogue_items where dialogue_id = d.id and question = 'tasks' and answer in ('pending','accepted')
    group by (position-1)/10 order by (position-1)/10
  loop
    for proposal in select * from jsonb_array_elements(fm_private.mcp_propose_tasks(token,batch.proposals,queries,'introduction'))
      with ordinality r(result,n)
    loop
      select * into strict item from fm_private.dialogue_items where id = batch.ids[proposal.n];
      if proposal.result->>'status' in ('limit','invalid') then
        limited := limited + 1;
        continue;
      end if;
      candidate := (proposal.result->>'id')::uuid;
      if proposal.result->>'status' = 'created' then
        insert into fm_private.dialogue_candidates(task_id) values (candidate);
      end if;
      select (t.due_at at time zone 'Asia/Tokyo')::date,c.due_conflict into existing_due,conflict
        from public.fm_tasks t join fm_private.dialogue_candidates c on c.task_id = t.id
        where t.id = candidate and t.user_id = u and t.status = 'inbox' and t.source = 'mcp' for update of t,c;
      if not found then
        update fm_private.dialogue_items set answer = 'exists' where id = item.id;
        continue;
      end if;
      if existing_due <> item.due_on then
        conflict := true;
        update fm_private.dialogue_candidates set due_conflict = true where task_id = candidate;
      end if;
      update public.fm_tasks set project = coalesce(project,item.project),
        due_at = case when not conflict then coalesce(due_at,(item.due_on + time '23:59') at time zone 'Asia/Tokyo') end
        where id = candidate and ((project is null and item.project is not null) or (conflict and due_at is not null)
          or (not conflict and due_at is null and item.due_on is not null));
      if fm_private.dialogue_limit(d.questions) = 12 and item.evidence is not null then
        update public.fm_task_origins set excerpt = item.evidence where task_id = candidate and excerpt is null;
      end if;
      update fm_private.dialogue_items set created_task = candidate where id = item.id;
    end loop;
  end loop;
  return limited;
end $$;

create or replace function public.fm_mcp_proposal_context(p_token_hash text, p_model text, p_titles text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  consent timestamptz;
  consent_version text;
begin
  if p_model is distinct from 'sarashina3-embedding' or coalesce(cardinality(p_titles), 0) not between 1 and 10
    or exists (select from unnest(p_titles) title where not fm_private.mcp_text_ok(title, 120)) then return null; end if;
  select ai_consent_version, ai_consent_at into consent_version, consent from public.fm_profiles
    where user_id = u and ai_consent_version in ('ai-v2','ai-v3');
  if consent is null then return null; end if;
  return (
    with active as (
      select t.title, fm_private.task_query_hash(t.title) h, max(t.updated_at) changed
      from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and fm_private.mcp_material_ok(t.title, 120)
      group by t.title
    ), cached as materialized (
      select text_hash from fm_private.mcp_title_sources(u, p_model)
    ), ready as (
      select a.title, a.h, a.changed, q.text_hash is not null as hit
      from active a left join cached q on q.text_hash = a.h
    ), missing as (
      select title, h from ready where not hit
      order by (select max(fm_private.mcp_overlap(fm_private.mcp_title_key(ready.title), fm_private.mcp_title_key(p)))
                from unnest(p_titles) p) desc, changed desc, h limit 16
    ), titles as (
      select title, h from missing
      union all
      (select title, h from ready where hit order by changed desc, h limit 118 - (select count(*) from missing))
    )
    select jsonb_build_object('ai_consent_version', consent_version, 'ai_consent_at', consent,
      'titles', array(select title from titles),
      'cached', coalesce((select jsonb_agg(jsonb_build_object('text_hash', e.text_hash))
        from cached e where e.text_hash in (
          select h from titles union all select fm_private.task_query_hash(title) from unnest(p_titles) title
        )), '[]'::jsonb))
  );
end
$$;

commit;
