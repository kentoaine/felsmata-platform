begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create unique index fm_tasks_owner_key on public.fm_tasks (user_id, id);
create unique index fm_task_nodes_owner_key on public.fm_task_nodes (user_id, task_id, id);

-- node_id が null ならタスク全体。版は既存の木の編集と同じく fm_tasks.updated_at。
create table public.fm_task_links (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  from_task uuid not null, from_node uuid, from_version timestamptz not null,
  to_task uuid not null, to_node uuid, to_version timestamptz not null,
  kind text not null check (kind in ('part','requires','before','same')),
  wait_minutes integer not null check (wait_minutes >= 0 and (kind = 'before' or wait_minutes = 0)),
  evidence jsonb not null,
  state text not null check (state in ('confirmed','candidate','rejected','unknown')),
  -- 受領時の端点・版は再送照合用に残す。欠損を記録できた側だけ外部キーを外す。
  from_missing boolean not null default false,
  to_missing boolean not null default false,
  live_from uuid generated always as (case when not from_missing then from_task end) stored,
  live_to uuid generated always as (case when not to_missing then to_task end) stored,
  rejected_reason text,
  created_at timestamptz not null default clock_timestamp(),
  expired_at timestamptz,
  primary key (user_id, id),
  check (from_task <> to_task),
  check ((state = 'rejected') = (rejected_reason is not null)),
  foreign key (user_id, live_from) references public.fm_tasks (user_id, id),
  foreign key (user_id, live_to) references public.fm_tasks (user_id, id),
  foreign key (user_id, live_from, from_node) references public.fm_task_nodes (user_id, task_id, id),
  foreign key (user_id, live_to, to_node) references public.fm_task_nodes (user_id, task_id, id)
);
create index fm_task_links_from on public.fm_task_links (user_id, live_from, from_node);
create index fm_task_links_to on public.fm_task_links (user_id, live_to, to_node);
alter table public.fm_task_links enable row level security;
revoke all on public.fm_task_links from public, anon, authenticated;
grant select (id, from_task, from_node, from_version, to_task, to_node, to_version, kind, wait_minutes,
  state, from_missing, to_missing)
  on public.fm_task_links to authenticated;
create policy fm_task_links_current on public.fm_task_links for select to authenticated
  using (user_id = (select auth.uid()) and expired_at is null and state in ('confirmed','unknown'));

-- タスク全体の前提は一工程だけの完了では満たさない。削除された ID の再利用でも復活させない。
create view public.fm_current_task_links with (security_invoker = true) as
select l.id, l.kind, l.wait_minutes, l.from_task, l.from_node, l.to_task, l.to_node,
  coalesce(a.updated_at, l.from_version) as from_version, coalesce(b.updated_at, l.to_version) as to_version,
  l.state, l.from_missing, l.to_missing,
  case when l.state = 'unknown' then 'unknown'
       when l.kind = 'same' then null
       when l.from_node is not null and n.done_at is not null then 'satisfied'
       when l.from_node is null and a.status = 'done' and a.completed_at is not null then 'satisfied'
       else 'pending' end as prerequisite
from public.fm_task_links l
left join public.fm_tasks a on a.id = l.from_task and not l.from_missing
left join public.fm_tasks b on b.id = l.to_task and not l.to_missing
left join public.fm_task_nodes n on n.task_id = a.id and n.id = l.from_node and n.archived_at is null;
revoke all on public.fm_current_task_links from public, anon, authenticated;
grant select on public.fm_current_task_links to authenticated;

-- 同値辺は開始同士・終了同士を双方向に移動できる。縮約後の閉路には必ず有向辺がある。
-- 追加した辺または編集した木を通る辺を起点にし、同値辺だけの往復は循環と数えない。
create function fm_private.task_link_cycle(p_user uuid, p_id uuid, p_task uuid default null) returns boolean
language sql stable set search_path = '' as $$
  with recursive links as (
    select id, kind, from_task, to_task,
      coalesce('n' || from_node, 't' || from_task) as a, coalesce('n' || to_node, 't' || to_task) as b
    from public.fm_task_links where user_id = p_user and expired_at is null and state = 'confirmed'
  ), trees as (
    select from_task as id from links union select to_task from links
  ), steps as (
    -- after_ids が null の旧工程は、同じ木の先行工程をすべて待つ。
    select s.id, array_agg(s.id) over (partition by s.task_id order by s.position, s.id
      rows between unbounded preceding and 1 preceding) as earlier
    from public.fm_task_steps s join trees t on t.id = s.task_id where s.user_id = p_user
  ), nodes as (
    select 'n' || n.id as id, coalesce('n' || n.parent_id, 't' || n.task_id) as parent,
      coalesce(n.after_ids, s.earlier) as after_ids
    from public.fm_task_nodes n join trees t on t.id = n.task_id left join steps s on s.id = n.id
    where n.user_id = p_user and archived_at is null
  ), vertices as (
    select 't' || id as id from trees union all select id from nodes
  ), edges (src, dst, directed) as (
    select 's' || id, 'f' || id, true from vertices
    union all select 's' || parent, 's' || id, true from nodes
    union all select 'f' || id, 'f' || parent, true from nodes
    union all select 'fn' || unnest(after_ids), 's' || id, true from nodes
    union all select 'f' || a, (case when kind = 'before' then 's' else 'f' end) || b, true
      from links where kind <> 'same'
    union all select phase || x, phase || y, false from links
      cross join lateral (values (a,b),(b,a)) pairs(x,y) cross join (values ('s'),('f')) phases(phase)
      where kind = 'same'
  ), walk (root, pos, directed) as (
    select phase || a, phase || a, false from links cross join (values ('s'),('f')) phases(phase) where id = p_id or from_task = p_task or to_task = p_task
    union
    select w.root, e.dst, w.directed or e.directed from walk w join edges e on e.src = w.pos
  )
  select exists (select from walk where root = pos and directed)
$$;
revoke all on function fm_private.task_link_cycle(uuid, uuid, uuid) from public, anon, authenticated;

-- 本人がこの操作で両端それぞれに明言した項目だけを記録する。題名や推定値は受け付けない。
create function fm_private.valid_link_claim(claim jsonb, is_node boolean) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(claim) = 'object'
    and claim ?& array['occurrence','outcomeId','acceptance']
    and (claim ? 'scope') = is_node
    and claim - array['occurrence','outcomeId','acceptance','scope','recipient','owner','edition'] = '{}'
    and not exists (select from jsonb_each(claim) where jsonb_typeof(value) <> 'string'
      or length(value #>> '{}') > 400 or value #>> '{}' !~ '[^[:space:]]')
$$;
revoke all on function fm_private.valid_link_claim(jsonb, boolean) from public, anon, authenticated;

-- 競合の解除後は到着順に依存せず、残った本人の記録だけで候補群を一括再評価する。
create function fm_private.restore_same_links(p_user uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  restored uuid[];
begin
  with claims as (
    select l.id, e.task, e.node, e.claim from public.fm_task_links l
      cross join lateral (values (from_task,from_node,evidence->'from'),
                                 (to_task,to_node,evidence->'to')) e(task,node,claim)
    where user_id = p_user and expired_at is null and kind = 'same' and not from_missing and not to_missing
      and evidence->>'source' = 'owner'
  ), ambiguous as (
    select task, node from claims group by task, node having count(distinct claim) > 1
  ), promoted as (
    update public.fm_task_links l set state = 'confirmed'
    where l.user_id = p_user and l.kind = 'same' and l.expired_at is null and l.state = 'candidate'
      and not l.from_missing and not l.to_missing and l.evidence->'from' = l.evidence->'to'
      and not exists (select from claims c join ambiguous a on c.task = a.task and c.node is not distinct from a.node
                      where c.id = l.id)
    returning l.id
  ) select array_agg(id) into restored from promoted;
  -- 保留中に依存が変わった場合、閉路に関わる対応は同時に候補へ戻す。
  update public.fm_task_links set state = 'candidate'
    where user_id = p_user and id = any(restored) and fm_private.task_link_cycle(p_user, id);
end $$;
revoke all on function fm_private.restore_same_links(uuid) from public, anon, authenticated;

create function fm_private.mark_missing_link_endpoint() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  task uuid;
  node uuid;
begin
  if tg_op = 'UPDATE' then
    if new.archived_at is null then return new; end if;
  end if;
  if tg_table_name = 'fm_tasks' then task := old.id;
  else task := old.task_id; node := old.id; end if;
  -- 退会の CASCADE 中は利用者が既に消えている。本人行の外部キーによる消去に任せる。
  if tg_op = 'DELETE' and not exists (select from auth.users where id = old.user_id) then return old; end if;
  if not exists (select from public.fm_task_links where user_id = old.user_id
    and ((live_from = task and (node is null or from_node = node))
      or (live_to = task and (node is null or to_node = node)))) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_task_links:' || old.user_id, 0));
  update public.fm_task_links
    set from_missing = from_missing or from_task = task, to_missing = to_missing or to_task = task,
        state = case when state = 'confirmed' then 'unknown' else state end
    where user_id = old.user_id and ((live_from = task and (node is null or from_node = node))
      or (live_to = task and (node is null or to_node = node)));
  perform fm_private.restore_same_links(old.user_id);
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function fm_private.mark_missing_link_endpoint() from public, anon, authenticated;
create trigger fm_missing_link_task before delete on public.fm_tasks
  for each row execute function fm_private.mark_missing_link_endpoint();
create trigger fm_missing_link_node before delete or update of archived_at on public.fm_task_nodes
  for each row when (old.archived_at is null) execute function fm_private.mark_missing_link_endpoint();

create function public.fm_add_task_link(
  p_id uuid, p_from_task uuid, p_from_node uuid, p_from_version timestamptz,
  p_to_task uuid, p_to_node uuid, p_to_version timestamptz, p_kind text, p_wait_minutes integer, p_evidence jsonb
) returns text language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  prior public.fm_task_links%rowtype;
  conflicts uuid[];
  resolution text := 'confirmed';
  reason text;
  a jsonb := p_evidence->'from';
  b jsonb := p_evidence->'to';
begin
  if uid is null or p_id is null or p_from_task is not distinct from p_to_task
    or p_kind is null or p_kind not in ('same','part','before','requires')
    or p_wait_minutes is null or p_wait_minutes < 0 or (p_kind <> 'before' and p_wait_minutes <> 0)
    or jsonb_typeof(p_evidence) is distinct from 'object' then return 'invalid_link'; end if;

  perform 1 from public.fm_tasks where user_id = uid and id in (p_from_task, p_to_task) order by id for share;
  -- 端点を共有しない同時追加でも、同一人物のグラフ検査と保存は直列に行う。
  perform pg_advisory_xact_lock(hashtextextended('fm_task_links:' || uid, 0));
  select * into prior from public.fm_task_links where user_id = uid and id = p_id;
  if found then
    if (prior.from_task, prior.from_node, prior.from_version, prior.to_task, prior.to_node, prior.to_version,
        prior.kind, prior.wait_minutes, prior.evidence) is distinct from
       (p_from_task, p_from_node, p_from_version, p_to_task, p_to_node, p_to_version,
        p_kind, p_wait_minutes, p_evidence) then return 'link_conflict'; end if;
    return case when prior.expired_at is null then prior.state else 'expired' end;
  end if;
  if (select count(*) from public.fm_tasks where user_id = uid and id in (p_from_task, p_to_task)) <> 2
    or (p_from_node is not null and not exists (select from public.fm_task_nodes where user_id = uid
      and task_id = p_from_task and id = p_from_node and archived_at is null))
    or (p_to_node is not null and not exists (select from public.fm_task_nodes where user_id = uid
      and task_id = p_to_task and id = p_to_node and archived_at is null)) then return 'endpoint_not_found'; end if;
  if exists (select from public.fm_tasks where user_id = uid and
    ((id = p_from_task and updated_at is distinct from p_from_version)
      or (id = p_to_task and updated_at is distinct from p_to_version))) then return 'task_changed'; end if;

  if p_evidence = '{"source":"suggestion"}' then
    resolution := 'candidate';
  elsif p_kind <> 'same' then
    if p_evidence <> '{"source":"owner"}' then return 'invalid_link'; end if;
  else
    if p_evidence - array['from','to'] <> '{"source":"owner"}'
      or (p_from_node is null) <> (p_to_node is null)
      or jsonb_typeof(a) is distinct from 'object' or jsonb_typeof(b) is distinct from 'object' then
      return 'invalid_link';
    end if;
    if not fm_private.valid_link_claim(a, p_from_node is not null)
      or not fm_private.valid_link_claim(b, p_to_node is not null) then return 'invalid_link'; end if;
    if exists (select from jsonb_each(a) where b ? key and b->key <> value) then
      resolution := 'rejected';
      reason := 'conflicting_fields';
    elsif a <> b then
      resolution := 'candidate';
    end if;
    -- 同じ対象について本人の記録が食い違うとき、先着した対応も確定から外す。
    -- 解除された記録や、項目の根拠がない推定候補は照合には使わない。
    select array_agg(l.id) into conflicts
      from public.fm_task_links l
        cross join lateral (values (l.from_task,l.from_node,l.evidence->'from'),
                                   (l.to_task,l.to_node,l.evidence->'to')) old_end(t,n,claim)
        join (values (p_from_task,p_from_node,a),(p_to_task,p_to_node,b)) new_end(t,n,claim)
          on old_end.t = new_end.t and old_end.n is not distinct from new_end.n
        where l.user_id = uid and l.expired_at is null and l.kind = 'same'
          and not l.from_missing and not l.to_missing and old_end.claim <> new_end.claim;
    if conflicts is not null then
      update public.fm_task_links set state = 'candidate'
        where user_id = uid and id = any(conflicts) and state = 'confirmed';
      if resolution = 'confirmed' then resolution := 'candidate'; end if;
    end if;
  end if;

  insert into public.fm_task_links(user_id,id,from_task,from_node,from_version,to_task,to_node,to_version,
    kind,wait_minutes,evidence,state,rejected_reason)
  values (uid,p_id,p_from_task,p_from_node,p_from_version,p_to_task,p_to_node,p_to_version,
    p_kind,p_wait_minutes,p_evidence,resolution,reason);
  if resolution = 'confirmed' and fm_private.task_link_cycle(uid, p_id) then
    delete from public.fm_task_links where user_id = uid and id = p_id;
    return 'link_cycle';
  end if;
  return resolution;
end $$;

create function public.fm_remove_task_link(p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('fm_task_links:' || auth.uid(), 0));
  update public.fm_task_links set expired_at = coalesce(expired_at, clock_timestamp())
    where user_id = auth.uid() and id = p_id;
  if not found then return false; end if;
  perform fm_private.restore_same_links(auth.uid());
  return true;
end $$;
revoke all on function public.fm_add_task_link(uuid,uuid,uuid,timestamptz,uuid,uuid,timestamptz,text,integer,jsonb),
  public.fm_remove_task_link(uuid) from public, anon, authenticated;
grant execute on function public.fm_add_task_link(uuid,uuid,uuid,timestamptz,uuid,uuid,timestamptz,text,integer,jsonb),
  public.fm_remove_task_link(uuid) to authenticated;
commit;
