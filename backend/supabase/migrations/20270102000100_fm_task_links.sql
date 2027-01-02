begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create unique index fm_tasks_owner_key on public.fm_tasks (user_id, id);
create unique index fm_task_nodes_owner_key on public.fm_task_nodes (user_id, task_id, id);

-- node_id が null ならタスク全体。版は既存の木の編集と同じく fm_tasks.updated_at。
create table public.fm_task_links (
  user_id uuid not null,
  id uuid not null,
  from_task uuid not null, from_node uuid, from_version timestamptz not null,
  to_task uuid not null, to_node uuid, to_version timestamptz not null,
  kind text not null check (kind in ('part','requires','before','same')),
  wait_minutes integer not null check (wait_minutes >= 0 and (kind = 'before' or wait_minutes = 0)),
  evidence jsonb not null,
  state text not null check (state in ('confirmed','candidate','rejected')),
  rejected_reason text,
  created_at timestamptz not null default clock_timestamp(),
  expired_at timestamptz,
  primary key (user_id, id),
  check (from_task <> to_task),
  check ((state = 'rejected') = (rejected_reason is not null)),
  foreign key (user_id, from_task) references public.fm_tasks (user_id, id) on delete cascade,
  foreign key (user_id, to_task) references public.fm_tasks (user_id, id) on delete cascade,
  foreign key (user_id, from_task, from_node) references public.fm_task_nodes (user_id, task_id, id) on delete cascade,
  foreign key (user_id, to_task, to_node) references public.fm_task_nodes (user_id, task_id, id) on delete cascade
);
create index fm_task_links_from on public.fm_task_links (user_id, from_task, from_node);
create index fm_task_links_to on public.fm_task_links (user_id, to_task, to_node);
alter table public.fm_task_links enable row level security;
revoke all on public.fm_task_links from public, anon, authenticated;
grant select (id, from_task, from_node, from_version, to_task, to_node, to_version, kind, wait_minutes)
  on public.fm_task_links to authenticated;
create policy fm_task_links_current on public.fm_task_links for select to authenticated
  using (user_id = (select auth.uid()) and expired_at is null and state = 'confirmed');

-- 旧版からの木の置換・編集でも、古い前提を完了扱いしたり新しい版に引き継いだりしない。
create function fm_private.expire_task_links() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_task_links set expired_at = clock_timestamp()
    where user_id = old.user_id and expired_at is null and (from_task = old.id or to_task = old.id);
  return null;
end $$;
revoke all on function fm_private.expire_task_links() from public, anon, authenticated;
create trigger fm_expire_task_links after update on public.fm_tasks
  for each row when (old.updated_at is distinct from new.updated_at) execute function fm_private.expire_task_links();

-- 同値辺は開始同士・終了同士を双方向に移動できる。縮約後の閉路には必ず有向辺がある。
-- 新しい辺の両端からだけ探索し、同値辺だけの往復は循環と数えない。
create function fm_private.task_link_cycle(p_user uuid, p_id uuid) returns boolean
language sql stable set search_path = '' as $$
  with recursive links as (
    select id, kind, from_task, to_task,
      coalesce('n' || from_node, 't' || from_task) as a, coalesce('n' || to_node, 't' || to_task) as b
    from public.fm_task_links where user_id = p_user and expired_at is null and state = 'confirmed'
  ), trees as (
    select from_task as id from links union select to_task from links
  ), nodes as (
    select 'n' || n.id as id, coalesce('n' || parent_id, 't' || task_id) as parent, after_ids
    from public.fm_task_nodes n join trees t on t.id = n.task_id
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
    select phase || a, phase || a, false from links cross join (values ('s'),('f')) phases(phase) where id = p_id
    union
    select w.root, e.dst, w.directed or e.directed from walk w join edges e on e.src = w.pos
  )
  select exists (select from walk where root = pos and directed)
$$;
revoke all on function fm_private.task_link_cycle(uuid, uuid) from public, anon, authenticated;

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
  perform 1 from public.fm_tasks where user_id = uid and id in (p_from_task, p_to_task) order by id for share;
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
    -- 同じ対象・同じ版について本人の記録が食い違うとき、先着した対応も確定から外す。
    -- 解除された記録や、項目の根拠がない推定候補は照合には使わない。
    select array_agg(l.id) into conflicts
      from public.fm_task_links l
        cross join lateral (values (l.from_task,l.from_node,l.evidence->'from'),
                                   (l.to_task,l.to_node,l.evidence->'to')) old_end(t,n,claim)
        join (values (p_from_task,p_from_node,a),(p_to_task,p_to_node,b)) new_end(t,n,claim)
          on old_end.t = new_end.t and old_end.n is not distinct from new_end.n
        where l.user_id = uid and l.expired_at is null and l.kind = 'same'
          and old_end.claim <> new_end.claim;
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
  update public.fm_task_links set expired_at = coalesce(expired_at, clock_timestamp())
    where user_id = auth.uid() and id = p_id;
  return found;
end $$;
revoke all on function public.fm_add_task_link(uuid,uuid,uuid,timestamptz,uuid,uuid,timestamptz,text,integer,jsonb),
  public.fm_remove_task_link(uuid) from public, anon, authenticated;
grant execute on function public.fm_add_task_link(uuid,uuid,uuid,timestamptz,uuid,uuid,timestamptz,text,integer,jsonb),
  public.fm_remove_task_link(uuid) to authenticated;
commit;
