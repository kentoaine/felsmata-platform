begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- ID と版は訂正した時点の記録。作業の削除、再分解や日次案の取り下げに連動させない。
create table public.fm_task_corrections (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  operation_id uuid not null,
  kind text not null check (kind in ('separate_pair', 'set_start', 'set_deadline', 'revoke')),
  fact_at timestamptz not null check (isfinite(fact_at)),
  received_at timestamptz not null default clock_timestamp(),
  task_id uuid,
  task_version timestamptz,
  node_id uuid,
  other_task_id uuid,
  other_version timestamptz,
  other_node_id uuid,
  occurrence date check (isfinite(occurrence)),
  value_at timestamptz check (isfinite(value_at)),
  revokes_id uuid,
  primary key (user_id, id),
  unique (user_id, operation_id),
  unique (user_id, revokes_id),
  foreign key (user_id, revokes_id) references public.fm_task_corrections(user_id, id),
  check ((kind = 'revoke') = (revokes_id is not null)),
  check ((kind <> 'revoke') = (task_id is not null) and (task_id is null) = (task_version is null)),
  check ((kind = 'separate_pair') = (other_task_id is not null) and (other_task_id is null) = (other_version is null)),
  check (case kind
    when 'revoke' then occurrence is null and value_at is null and node_id is null and other_node_id is null
    when 'separate_pair' then value_at is null and (node_id is null) = (other_node_id is null)
      and (task_id < other_task_id or (task_id = other_task_id and node_id is not null and node_id < other_node_id))
    else occurrence is not null and value_at is not null and node_id is null and other_node_id is null end)
);
create index fm_task_corrections_target on public.fm_task_corrections(user_id, task_id, occurrence, fact_at desc);
create index fm_task_corrections_other on public.fm_task_corrections(user_id, other_task_id, occurrence)
  where other_task_id is not null;
alter table public.fm_task_corrections enable row level security;
revoke all on public.fm_task_corrections from public, anon, authenticated, service_role;
grant select on public.fm_task_corrections to authenticated;
create policy fm_task_corrections_owner on public.fm_task_corrections for select to authenticated
  using (user_id = (select auth.uid()) and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'false');

-- 既存の作業・実績を上書きしない。単発の指定は対象日だけで、本人の指定は推定より先に使う。
-- 別件指定の一行が分離と再結合禁止を同時に表す。帰属不明の実績をどちらにも移さない。
create view public.fm_active_task_corrections with (security_invoker = true) as
  select distinct on (c.user_id, c.task_id, c.node_id, c.other_task_id, c.other_node_id, c.occurrence, c.kind)
    c.*, 'owner'::text as priority, c.kind = 'separate_pair' as prevent_merge
  from public.fm_task_corrections c
  where c.revokes_id is null and not exists (
    select from public.fm_task_corrections r where r.user_id = c.user_id and r.revokes_id = c.id
  )
  order by c.user_id, c.task_id, c.node_id, c.other_task_id, c.other_node_id, c.occurrence, c.kind,
    c.fact_at desc, c.operation_id desc;
revoke all on public.fm_active_task_corrections from public, anon, authenticated, service_role;
grant select on public.fm_active_task_corrections to authenticated;

-- 一回分の時刻と分離指定を同じスナップショットで読む。旧端末や後着の推定が
-- タスク本体を更新しても、その回の本人指定が優先する。解除時は元の値を再び使える。
create function public.fm_task_correction_state(p_task_id uuid, p_occurrence date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with scoped as (
    select c.id, c.kind, c.fact_at, c.task_id, c.task_version, c.node_id,
      c.other_task_id, c.other_version, c.other_node_id, c.occurrence, c.value_at, c.priority, c.prevent_merge
    from public.fm_active_task_corrections c
    where c.user_id = (select auth.uid()) and p_task_id in (c.task_id, c.other_task_id)
      and (c.occurrence is null or c.occurrence = p_occurrence)
  )
  select jsonb_build_object(
    'startAt', coalesce((select value_at from scoped where kind = 'set_start'), t.planned_at),
    'dueAt', coalesce((select value_at from scoped where kind = 'set_deadline'), t.due_at),
    'corrections', coalesce((select jsonb_agg(s order by s.id) from scoped s), '[]'::jsonb)
  ) from public.fm_tasks t where t.user_id = (select auth.uid()) and t.id = p_task_id
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'false' and isfinite(p_occurrence);
$$;
revoke all on function public.fm_task_correction_state from public, anon, authenticated, service_role;
grant execute on function public.fm_task_correction_state to authenticated;

-- 書き込みは本人確認・版照合を行うこの関数だけ。公開 RPC には user_id を渡せない。
create function fm_private.record_task_correction(
  p_operation_id uuid, p_kind text, p_fact_at timestamptz,
  p_task_id uuid, p_task_version timestamptz, p_node_id uuid,
  p_other_task_id uuid, p_other_version timestamptz, p_other_node_id uuid,
  p_occurrence date, p_value_at timestamptz, p_revokes_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  prior public.fm_task_corrections%rowtype;
  result uuid;
begin
  if u is null or coalesce(auth.jwt() ->> 'is_anonymous', 'false') <> 'false' then
    raise insufficient_privilege;
  end if;
  -- 両端の向きを正規化し、逆順の再送でも同じ訂正を参照する。
  if (p_task_id, p_node_id) > (p_other_task_id, p_other_node_id) then
    select p_other_task_id, p_other_version, p_other_node_id, p_task_id, p_task_version, p_node_id
      into p_task_id, p_task_version, p_node_id, p_other_task_id, p_other_version, p_other_node_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('task-correction:' || u::text, 0));
  select * into prior from public.fm_task_corrections where user_id = u and operation_id = p_operation_id;
  if found then
    if (prior.kind, prior.fact_at, prior.task_id, prior.task_version, prior.node_id,
        prior.other_task_id, prior.other_version, prior.other_node_id, prior.occurrence, prior.value_at, prior.revokes_id)
      is distinct from (p_kind, p_fact_at, p_task_id, p_task_version, p_node_id,
        p_other_task_id, p_other_version, p_other_node_id, p_occurrence, p_value_at, p_revokes_id) then
      raise sqlstate 'PT409' using message = 'operation_conflict';
    end if;
    return prior.id;
  end if;

  if p_kind = 'revoke' then
    -- 元の作業がなくても、本人の元操作を指して解除できる。
    if not exists (select from public.fm_task_corrections
        where user_id = u and id = p_revokes_id and revokes_id is null and fact_at <= p_fact_at)
      or exists (select from public.fm_task_corrections where user_id = u and revokes_id = p_revokes_id) then
      raise sqlstate 'PT409' using message = 'correction_changed';
    end if;
  else
    -- 旧 steps と木の変更も反映される親タスクの updated_at を期待版にする。
    perform 1 from public.fm_tasks
      where user_id = u and id in (p_task_id, p_other_task_id) order by id for share;
    if not exists (select from public.fm_tasks where user_id = u and id = p_task_id and updated_at = p_task_version)
      or (p_other_task_id is not null and not exists (select from public.fm_tasks
        where user_id = u and id = p_other_task_id and updated_at = p_other_version))
      or (p_node_id is not null and not exists (select from public.fm_task_nodes
        where user_id = u and task_id = p_task_id and id = p_node_id and archived_at is null))
      or (p_other_node_id is not null and not exists (select from public.fm_task_nodes
        where user_id = u and task_id = p_other_task_id and id = p_other_node_id and archived_at is null)) then
      raise sqlstate 'PT409' using message = 'target_changed';
    end if;
  end if;

  insert into public.fm_task_corrections(user_id, operation_id, kind, fact_at, task_id, task_version, node_id,
    other_task_id, other_version, other_node_id, occurrence, value_at, revokes_id)
  values (u, p_operation_id, p_kind, p_fact_at, p_task_id, p_task_version, p_node_id,
    p_other_task_id, p_other_version, p_other_node_id, p_occurrence, p_value_at, p_revokes_id)
  returning id into result;
  return result;
end $$;

create function public.fm_record_task_correction(
  p_operation_id uuid, p_kind text, p_fact_at timestamptz,
  p_task_id uuid default null, p_task_version timestamptz default null, p_node_id uuid default null,
  p_other_task_id uuid default null, p_other_version timestamptz default null, p_other_node_id uuid default null,
  p_occurrence date default null, p_value_at timestamptz default null, p_revokes_id uuid default null
) returns uuid language sql security invoker set search_path = ''
return fm_private.record_task_correction(p_operation_id, p_kind, p_fact_at, p_task_id, p_task_version, p_node_id,
  p_other_task_id, p_other_version, p_other_node_id, p_occurrence, p_value_at, p_revokes_id);

revoke all on function fm_private.record_task_correction, public.fm_record_task_correction from public, anon, authenticated, service_role;
grant execute on function fm_private.record_task_correction, public.fm_record_task_correction to authenticated;
commit;
