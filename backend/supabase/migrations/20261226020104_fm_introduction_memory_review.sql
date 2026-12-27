begin;
set local lock_timeout = '2s';

alter table fm_private.introduction_items add column observed_at timestamptz not null default now(),
  add column review_context_id uuid references public.fm_context_items(id) on delete set null;

create or replace function fm_private.introduction_result(p_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'phase', i.phase, 'expires_at', coalesce(i.review_until,i.send_until),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'topic', c.topic, 'text', t.label, 'kind', case when t.task_kind is null then 'memory' else 'task' end,
      'basis', c.basis, 'due_on', c.due_on, 'answer', c.answer)
      || case when t.context_kind is not null and c.answer = 'pending' then
        jsonb_build_object('intake',jsonb_build_object('kind',t.context_kind,'structured',t.structured,'observed_at',c.observed_at))
        else '{}' end
      || case when ctx.id is not null then
        jsonb_build_object('pending_context_id',ctx.id,'replacement',ctx.replacement) else '{}' end order by c.position)
      from fm_private.introduction_items c join fm_private.introduction_topics t using (topic)
      left join public.fm_context_items ctx on ctx.id = c.review_context_id and ctx.status = 'pending' and ctx.user_id = auth.uid()
      where c.introduction_id = i.id), '[]'::jsonb))
  from fm_private.agent_introductions i where i.id = p_id and i.phase <> 'closed'
$$;

create function public.fm_decide_introduction(p_id uuid, p_topic text, p_accept boolean, p_review jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  i fm_private.agent_introductions%rowtype := fm_private.owned_introduction(p_id);
  u uuid := auth.uid();
  candidate record;
  answer_value text := 'declined';
  created uuid;
  item jsonb;
  context_id uuid;
  client_label text;
begin
  if i.id is null or i.phase not in ('ready','done') then return '{"error":"inactive"}'; end if;
  select c.basis, c.due_on, c.answer, c.observed_at, t.label, t.task_kind, t.context_kind, t.structured into candidate
    from fm_private.introduction_items c join fm_private.introduction_topics t using (topic)
    where c.introduction_id = p_id and c.topic = p_topic;
  if not found or p_accept is null then return '{"error":"invalid"}'; end if;
  if p_review is not null and (not p_accept or candidate.context_kind is null or jsonb_typeof(p_review) <> 'object'
    or p_review - array['confidence','kind','replacement','same'] <> '{}'
    or (p_review ? 'kind' and p_review->>'kind' is distinct from candidate.context_kind and
      (candidate.context_kind = 'preference' or coalesce(p_review->>'kind','') not in ('work_style','project'))))
    then return '{"error":"invalid"}'; end if;
  if candidate.answer <> 'pending' then
    if p_accept <> (candidate.answer <> 'declined') then return '{"error":"conflict"}'; end if;
    return fm_private.introduction_result(p_id);
  end if;
  if p_accept then
    perform fm_private.mcp_remaining(u, case when candidate.task_kind is null then 'context' else 'inbox' end);
    if i.review_until <= clock_timestamp() then
      delete from fm_private.agent_introductions where id = p_id;
      return '{"error":"inactive"}';
    end if;
    answer_value := 'exists';
    if candidate.task_kind is not null then
      if not exists (select from public.fm_tasks t where t.user_id = u and t.status in ('open','inbox')
        and t.completed_at is null and fm_private.mcp_title_key(t.title) = fm_private.mcp_title_key(candidate.label)) then
        created := public.fm_create_open_task(jsonb_build_object('title',candidate.label,'kind',nullif(candidate.task_kind,'auto'),
          'source','mcp','due_at',(candidate.due_on + time '23:59') at time zone 'Asia/Tokyo'));
        answer_value := 'accepted';
      end if;
    else
      item := jsonb_build_object('kind',coalesce(p_review->>'kind',candidate.context_kind),'statement',candidate.label,
        'basis',candidate.basis,'structured',candidate.structured,'observed_at',candidate.observed_at,
        'confidence',coalesce((p_review->>'confidence')::smallint,0));
      if p_review->>'replacement' is not null then
        item := item || jsonb_build_object('replacement',p_review->'replacement');
      end if;
      if p_review->>'same' is distinct from 'true' and fm_private.context_match(u,item) is null and not exists (
        select from public.fm_memories m where m.user_id = u and m.kind = 'long' and m.confirmed_at is not null
          and m.superseded_at is null and m.superseded_by is null
          and (fm_private.mcp_title_key(m.body) = fm_private.mcp_title_key(candidate.label)
            or (m.context_kind = 'time' and m.context = candidate.structured->'context'))) then
        select left(client_name,40) into client_label from public.fm_mcp_grants where id = i.grant_id;
        context_id := fm_private.add_context_item(u,'introduction',client_label,item);
        if not item ? 'replacement' then perform public.fm_reply_context(context_id,true); end if;
        answer_value := 'accepted';
      end if;
    end if;
  end if;
  update fm_private.introduction_items set answer = answer_value, review_context_id = context_id
    where introduction_id = p_id and topic = p_topic;
  if not exists (select from fm_private.introduction_items where introduction_id = p_id and answer = 'pending') then
    update fm_private.agent_introductions set phase = 'done' where id = p_id;
  end if;
  return fm_private.introduction_result(p_id) || jsonb_strip_nulls(jsonb_build_object('created_task',created));
end $$;

revoke all on function public.fm_decide_introduction(uuid,text,boolean,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fm_decide_introduction(uuid,text,boolean,jsonb) to authenticated;

create or replace function public.fm_decide_introduction(p_id uuid, p_topic text, p_accept boolean) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.fm_decide_introduction(p_id, p_topic, p_accept, null)
$$;

commit;
