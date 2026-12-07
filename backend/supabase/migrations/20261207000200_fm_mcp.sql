-- 外部 AI（MCP）からの出口。接続キーを持つ相手に、その利用者のタスクと段階だけを返す。
-- Worker はサービスキーを持たないので、キーの照合と範囲の絞り込みを DB の関数で行う。

create schema if not exists fm_private;
revoke all on schema fm_private from public, anon, authenticated;

create function fm_private.mcp_user(p_key text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
begin
  update public.fm_mcp_keys
    set last_used_at = now()
    where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and revoked_at is null
    returning user_id into v_user;
  if v_user is null then
    raise exception 'invalid mcp key' using errcode = '28000';
  end if;
  return v_user;
end
$$;

create function public.fm_mcp_tasks(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := fm_private.mcp_user(p_key);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at, 'load', t.load,
      'category', c.name,
      'steps', coalesce((
        select jsonb_agg(jsonb_build_object('title', s.title, 'minutes', s.minutes, 'done', s.done_at is not null) order by s.position)
        from public.fm_task_steps s where s.task_id = t.id
      ), '[]'::jsonb)
    ) order by t.due_at nulls last)
    from public.fm_tasks t left join public.fm_categories c on c.id = t.category_id
    where t.user_id = v_user and t.status = 'open'
  ), '[]'::jsonb);
end
$$;

create function public.fm_mcp_condition(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := fm_private.mcp_user(p_key);
begin
  return (
    select jsonb_build_object('day', d.day, 'level', d.level)
    from public.fm_condition_daily d
    where d.user_id = v_user order by d.day desc limit 1
  );
end
$$;

create function public.fm_mcp_add_task(p_key text, p_title text, p_due_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := fm_private.mcp_user(p_key);
  v_id uuid;
begin
  insert into public.fm_tasks (user_id, title, due_at, status, source)
    values (v_user, p_title, p_due_at, 'inbox', 'mcp') returning id into v_id;
  return v_id;
end
$$;

create function public.fm_mcp_prep_requests(p_key text, p_agent text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := fm_private.mcp_user(p_key);
  v_rows jsonb;
begin
  with claimed as (
    update public.fm_prep_requests r
      set status = 'claimed', claimed_by = p_agent
      where r.user_id = v_user and r.status = 'pending' and r.starts_at > now()
      returning r.id, r.task_id, r.starts_at, r.instructions
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'starts_at', c.starts_at, 'instructions', c.instructions, 'task', t.title, 'goal', t.goal
  )), '[]'::jsonb) into v_rows
  from claimed c join public.fm_tasks t on t.id = c.task_id;
  return v_rows;
end
$$;

create function public.fm_mcp_prep_done(p_key text, p_id uuid, p_result text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := fm_private.mcp_user(p_key);
begin
  update public.fm_prep_requests
    set status = 'done', result = left(p_result, 4000)
    where id = p_id and user_id = v_user and status = 'claimed';
  return found;
end
$$;

revoke all on function public.fm_mcp_tasks(text), public.fm_mcp_condition(text),
  public.fm_mcp_add_task(text, text, timestamptz), public.fm_mcp_prep_requests(text, text),
  public.fm_mcp_prep_done(text, uuid, text) from public;
grant execute on function public.fm_mcp_tasks(text), public.fm_mcp_condition(text),
  public.fm_mcp_add_task(text, text, timestamptz), public.fm_mcp_prep_requests(text, text),
  public.fm_mcp_prep_done(text, uuid, text) to anon, authenticated;
