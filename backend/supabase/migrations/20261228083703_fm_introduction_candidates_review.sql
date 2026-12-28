-- 初回の対話で作る候補だけを24時間60件の別枠にする。既存の候補と作成記録は変更しない。
-- 項目に締切の不一致を記録する。既存の項目は日付を保ち、不一致を示す印は付けない。
-- 次の残数確認時に削除するのは、これまでどおり同じ利用者、同じ枠の24時間を過ぎた作成記録だけ。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table fm_private.dialogue_items add column due_conflict boolean not null default false
  check (not due_conflict or (question = 'tasks' and basis = 'user_said' and due_on is null));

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

create function fm_private.mcp_inbox_task(p_user uuid, p_title text, p_due_at timestamptz, p_action text, p_project text)
returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
begin
  insert into fm_private.mcp_writes(user_id, action) values (p_user, p_action);
  insert into public.fm_tasks(user_id, title, due_at, status, source, project)
    values (p_user, p_title, p_due_at, 'inbox', 'mcp', p_project) returning id into task;
  if p_action = 'introduction' then
    insert into fm_private.dialogue_candidates(task_id) values (task);
  end if;
  return task;
end
$$;

create or replace function fm_private.mcp_inbox_task(p_user uuid, p_title text, p_due_at timestamptz) returns uuid
language sql security invoker set search_path = '' as $$
  select fm_private.mcp_inbox_task(p_user, p_title, p_due_at, 'inbox', null)
$$;

create function fm_private.mcp_title_match(u uuid, proposed text, hashes text[], p_project text) returns uuid
language sql stable security invoker set search_path = '' as $$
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
    select t.id, t.status, t.created_at, p_project is not null and t.project is not null same_project,
      fm_private.mcp_title_key(t.title) = n.name exact,
      fm_private.mcp_similarity(n.name, fm_private.mcp_title_key(t.title), n.embedding, q.embedding) score,
      case when n.embedding is not null and q.embedding is not null then 0.90::real else 0.80::float8 end threshold
    from public.fm_tasks t cross join needle n
    left join vectors q on q.text_hash = fm_private.task_query_hash(t.title)
    where t.user_id = u and t.status in ('open','inbox')
      and (p_project is null or t.project is null or fm_private.mcp_title_key(t.project) = fm_private.mcp_title_key(p_project))
  )
  select id from scores where exact or score >= threshold
    order by exact desc, same_project desc, score desc, (status = 'open') desc, created_at, id limit 1
$$;

create or replace function fm_private.mcp_title_match(u uuid, proposed text, hashes text[]) returns uuid
language sql stable security invoker set search_path = '' as $$
  select fm_private.mcp_title_match(u, proposed, hashes, null)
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
  proposed_project text;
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
      proposed_project := case when p_action = 'introduction' then item->>'project' end;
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
      if task is null then task := fm_private.mcp_title_match(g.user_id, title, hashes, proposed_project); end if;
      if task is not null then
        if proposed_project is not null then
          update public.fm_tasks t set project = proposed_project
            where t.id = task and t.user_id = g.user_id and t.status = 'inbox' and t.source = 'mcp'
              and t.project is null and exists (select from fm_private.dialogue_candidates c where c.task_id = t.id);
        end if;
        outcome := 'duplicate';
      elsif available = 0 then
        results := results || jsonb_build_object('status', 'limit');
        continue;
      else
        task := fm_private.mcp_inbox_task(g.user_id, title, due_at, p_action, proposed_project);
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

revoke all on function fm_private.mcp_inbox_task(uuid,text,timestamptz,text,text),
  fm_private.mcp_title_match(uuid,text,text[],text),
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
      'title',statement,'project',project,'due_at',(due_on + time '23:59') at time zone 'Asia/Tokyo',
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
      select (t.due_at at time zone 'Asia/Tokyo')::date,c.due_conflict into existing_due,conflict
        from public.fm_tasks t join fm_private.dialogue_candidates c on c.task_id = t.id
        where t.id = candidate and t.user_id = u and t.status = 'inbox' and t.source = 'mcp' for update of t,c;
      if not found then
        update fm_private.dialogue_items set answer = 'exists' where id = item.id;
        continue;
      end if;
      if item.due_conflict or existing_due <> item.due_on then
        conflict := true;
        update fm_private.dialogue_candidates set due_conflict = true where task_id = candidate;
      end if;
      update public.fm_tasks set due_at = case when not conflict then (item.due_on + time '23:59') at time zone 'Asia/Tokyo' end
        where id = candidate and ((conflict and due_at is not null)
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
  if p_model is distinct from 'sarashina3-embedding' or coalesce(cardinality(p_titles), 0) not between 1 and 12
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
      (select title, h from ready where hit order by changed desc, h
        limit 128 - greatest(10,cardinality(p_titles)) - (select count(*) from missing))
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

create or replace function fm_private.dialogue_follow_ups(d fm_private.dialogues) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with items as (
    select * from fm_private.dialogue_items where dialogue_id = d.id and answer <> 'declined'
  ), tasks as (select * from items where question = 'tasks'),
  projects as (
    select distinct on (fm_private.mcp_title_key(project)) project,position
      from items where question = 'projects' and project is not null
      order by fm_private.mcp_title_key(project),position
  ), gaps as (
    select 1 priority, position, jsonb_build_object('task',id,'ask',coalesce('「' || project || '」で','')
      || '「' || statement || '」の締切は分かる？ 本人が明言した年月日だけ教えて。') prompt
      from tasks where due_on is null and not due_conflict
    union all
    select 2, position, jsonb_build_object('project',project,'ask','「' || project || '」で本人がやることは？ 締切や進み具合は？')
      from projects p where not exists (
        select from tasks t where fm_private.mcp_title_key(t.project) = fm_private.mcp_title_key(p.project))
    union all
    select 3, 1, jsonb_build_object('ask','ここまでに出ていない用件は？ プロジェクトに属さないものも教えて。')
      where not exists (select from tasks where project is null)
  )
  select coalesce(jsonb_agg(prompt order by n,priority),'[]') from (
    select prompt, priority, row_number() over (partition by priority order by position) n from gaps
      where fm_private.dialogue_limit(d.questions) = 12 and 'tasks' = any(d.questions)
        and (priority = 1 or (select count(*) from tasks) < 12)
      order by n,priority limit 3
  ) ranked
$$;

create or replace function public.fm_mcp_answer_introduction(
  p_token_hash text,p_id uuid,p_question text,p_items jsonb,p_dropped jsonb,p_follow_up int,p_digest text,p_queries jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  info jsonb := public.fm_mcp_get_introduction(p_token_hash,p_id,p_question,p_follow_up,p_digest);
  d fm_private.dialogues%rowtype;
  item jsonb;
  extra jsonb;
  previous fm_private.dialogue_items%rowtype;
  proposed_project text;
  conflict boolean;
  item_limit int := (info->>'limit')::int;
  item_count int;
  received int := 0;
  limited int := 0;
  remaining int;
  receipt jsonb;
begin
  if info ? 'error' then return info; end if;
  if info ? 'receipt' then return info->'receipt'; end if;
  select * into strict d from fm_private.dialogues where id = p_id;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_dropped) is distinct from 'object'
    or p_dropped - array['invalid','duplicate'] <> '{}'
    or not fm_private.context_minute_ok(p_dropped->'invalid',0,2000)
    or not fm_private.context_minute_ok(p_dropped->'duplicate',0,2000)
    or jsonb_array_length(p_items) > item_limit then return '{"error":"invalid"}'; end if;
  if p_follow_up > 0 then extra := d.follow_ups->(p_follow_up - 1); end if;
  select count(*) into item_count from fm_private.dialogue_items where dialogue_id = p_id and question = p_question;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' or item - array['text','basis','evidence','due_on','due_conflict','masked','project','condition'] <> '{}'
      or (item->>'basis' in ('user_said','inferred')) is not true
      or jsonb_typeof(item->'masked') is distinct from 'boolean'
      or jsonb_typeof(item->'text') is distinct from 'string' or char_length(item->>'text') not between 1 and 120
      or (item ? 'evidence' and (jsonb_typeof(item->'evidence') <> 'string' or char_length(item->>'evidence') not between 1 and 160))
      or (item ? 'project' and (jsonb_typeof(item->'project') <> 'string' or char_length(item->>'project') not between 1 and 60))
      or (item ? 'due_conflict' and (p_question <> 'tasks' or item->>'basis' <> 'user_said'
        or item ? 'due_on' or item->'due_conflict' <> 'true'::jsonb))
      or (item ? 'due_on' and (p_question <> 'tasks' or item->>'basis' <> 'user_said'
        or (item->>'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') is not true
        or not pg_input_is_valid(item->>'due_on','date'))) then return '{"error":"invalid"}'; end if;
  end loop;
  for item in select value from jsonb_array_elements(p_items) loop
    if not fm_private.mcp_material_ok(item->>'text',120)
      or (item ? 'evidence' and not fm_private.mcp_material_ok(item->>'evidence',160))
      or (item ? 'project' and not fm_private.mcp_material_ok(item->>'project',60)) then
      p_dropped := p_dropped || jsonb_build_object('invalid',(p_dropped->>'invalid')::int + 1);
      continue;
    end if;
    proposed_project := coalesce(extra->>'project',item->>'project');
    conflict := item ? 'due_conflict';
    if p_follow_up > 0 then
      select * into previous from fm_private.dialogue_items where dialogue_id = d.id and question = 'tasks'
        and (id = (extra->>'task')::uuid or (
          fm_private.mcp_title_key(statement) = fm_private.mcp_title_key(item->>'text')
          and (project is null or proposed_project is null
            or fm_private.mcp_title_key(project) = fm_private.mcp_title_key(proposed_project))))
        order by (id = (extra->>'task')::uuid) desc nulls last,
          (project is not null and proposed_project is not null) desc,position limit 1;
      if found then
        if previous.answer <> 'declined' then
          conflict := conflict or previous.due_conflict
            or (previous.due_on is not null and item ? 'due_on' and previous.due_on <> (item->>'due_on')::date);
          update fm_private.dialogue_items set
            due_conflict = conflict, due_on = case when not conflict then coalesce(due_on,(item->>'due_on')::date) end,
            basis = case when conflict or item ? 'due_on' then 'user_said' else basis end,
            project = coalesce(project,proposed_project), evidence = coalesce(evidence,item->>'evidence'),
            masked = masked or (item->>'masked')::boolean where id = previous.id;
          received := received + 1;
        end if;
        continue;
      end if;
    end if;
    if item_count >= item_limit then
      limited := limited + 1;
      continue;
    end if;
    item_count := item_count + 1;
    insert into fm_private.dialogue_items(dialogue_id,question,position,statement,basis,evidence,due_on,due_conflict,masked,project,plan_condition)
      values (d.id,p_question,item_count,item->>'text',item->>'basis',item->>'evidence',(item->>'due_on')::date,
        conflict,(item->>'masked')::boolean,proposed_project,item->'condition');
    received := received + 1;
  end loop;
  if d.current_turn = cardinality(d.questions) then d.follow_ups := fm_private.dialogue_follow_ups(d); end if;
  remaining := cardinality(d.questions) + jsonb_array_length(d.follow_ups) - d.current_turn;
  if remaining = 0 then
    limited := limited + fm_private.dialogue_propose(d,p_token_hash,p_queries);
    d.expires_at := clock_timestamp() + interval '24 hours';
  end if;
  d.current_turn := d.current_turn + 1;
  receipt := jsonb_build_object('received',received,'dropped',p_dropped,
    'next',fm_private.dialogue_prompt(d),'remaining',remaining);
  if limited > 0 then receipt := receipt || jsonb_build_object('limited',limited); end if;
  update fm_private.dialogues set current_turn = d.current_turn,follow_ups = d.follow_ups,expires_at = d.expires_at,
    last_digest = extensions.digest(jsonb_build_array(p_question,p_follow_up,p_digest)::text,'sha256'),last_receipt = receipt
    where id = d.id;
  return receipt;
exception when check_violation then return '{"error":"invalid"}';
end $$;

commit;
