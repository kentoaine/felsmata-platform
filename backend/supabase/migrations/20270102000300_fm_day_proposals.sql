begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 本人の計画日ごとの作業版。確定枠は再承認するまで編集で置き換えない。
create table public.fm_day_proposals (
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_date date not null,
  proposal jsonb not null,
  snapshot_hash bytea not null,
  sync_pending boolean not null default false,
  primary key (user_id, plan_date)
);
create table fm_private.day_proposal_operations (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  request_hash text not null,
  result jsonb not null,
  primary key (user_id, operation_id)
);
alter table public.fm_day_proposals enable row level security;
alter table fm_private.day_proposal_operations enable row level security;
revoke all on public.fm_day_proposals, fm_private.day_proposal_operations from public, anon, authenticated;
grant select (plan_date, user_id) on public.fm_day_proposals to authenticated;
create policy fm_day_proposals_own on public.fm_day_proposals for select to authenticated
  using (user_id = (select auth.uid()));

-- 旧 RPC は invoker で実行される。管理中の当日だけ旧端末の再計算による再公開を抑止。
-- 実績の完了・取消と、タスク削除や工程置換に伴うトリガーはそのまま通す。
create function fm_private.guard_day_publication() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  today date := ((now() at time zone 'Asia/Tokyo') - interval '4 hours')::date;
begin
  if current_user = 'authenticated' and pg_trigger_depth() = 1
    and (tg_table_name <> 'fm_placements' or old.plan_date = today or new.plan_date = today)
    and exists (select from public.fm_day_proposals where user_id = auth.uid() and plan_date = today) then
    if tg_table_name = 'fm_placements' and tg_op = 'UPDATE' then
      -- 実績だけの変更を許し、完了や取消に便乗した時刻・分数などの上書きを防ぐ。
      if to_jsonb(new) - array['outcome','done_at'] = to_jsonb(old) - array['outcome','done_at'] then
        if old.outcome = 'pending' and new.outcome = 'done' and new.done_at is not null then return new; end if;
        if old.outcome = 'done' and new.outcome = 'pending' and new.done_at is null
          and exists (select from public.fm_task_steps s where s.id = old.step_id
            and s.task_id = old.task_id and s.done_at is null) then return new; end if;
      end if;
    end if;
    return null;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function fm_private.guard_day_publication() from public, anon, authenticated;
create trigger fm_guard_day_placements before insert or update or delete on public.fm_placements
  for each row execute function fm_private.guard_day_publication();
create trigger fm_guard_day_assignments before insert or update or delete on public.fm_day_assignments
  for each row execute function fm_private.guard_day_publication();
create trigger fm_guard_day_outlooks before insert or update or delete on public.fm_day_outlooks
  for each row execute function fm_private.guard_day_publication();

create function public.fm_read_day_proposal(p_date date, p_operation uuid, p_hash text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  receipt fm_private.day_proposal_operations%rowtype;
  current_plan jsonb;
begin
  select * into receipt from fm_private.day_proposal_operations where user_id = auth.uid() and operation_id = p_operation;
  if found then
    if receipt.request_hash = p_hash and receipt.result->>'date' = p_date::text then
      return jsonb_build_object('current',null,'replay',receipt.result);
    end if;
    return jsonb_build_object('current',null,'conflict',true);
  end if;
  select proposal into current_plan from public.fm_day_proposals where user_id = auth.uid() and plan_date = p_date;
  return jsonb_build_object('current',current_plan);
end $$;

create function public.fm_save_day_proposal(
  p_date date, p_operation uuid, p_hash text, p_action text, p_expected jsonb, p_snapshot jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  checked jsonb;
  prior jsonb;
  result jsonb;
  slots jsonb := p_snapshot->'slots';
  approved jsonb;
  withdrawn jsonb;
  target uuid;
  target_task uuid;
  withdrawn_tasks jsonb;
  revision int;
  changed constant jsonb := '{"error":"proposal_changed"}';
  stale constant jsonb := '{"error":"inputs_changed"}';
  protected constant jsonb := '{"error":"protected_slot"}';
  clock_ms bigint;
  fingerprint bytea := sha256(convert_to(p_snapshot::text, 'UTF8'));
begin
  if uid is null or p_operation is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
    or p_action is null or p_action not in ('draft','adjust','approve','withdraw') then return changed; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text), p_date - date '2000-01-01');
  checked := public.fm_read_day_proposal(p_date,p_operation,p_hash);
  if checked ? 'replay' then return checked->'replay'; end if;
  if checked ? 'conflict' or p_date is distinct from fm_private.group_plan_day(clock_timestamp()) then return changed; end if;
  prior := nullif(checked->'current','null');
  if prior is null then
    if p_action <> 'draft' or p_expected is not null then return changed; end if;
  elsif p_expected is distinct from jsonb_build_object('proposalId',prior->'proposalId',
      'version',prior->'version','inputVersion',prior->'inputVersion') or prior->>'state' = 'withdrawn' then
    return changed;
  end if;
  revision := coalesce((prior->>'version')::int,0) + 1;
  approved := coalesce(prior->'approvedSlots','[]');
  withdrawn := coalesce(prior->'withdrawn','[]');
  withdrawn_tasks := coalesce(prior->'withdrawnTasks','[]');
  clock_ms := floor(extract(epoch from clock_timestamp()) * 1000);
  if p_action = 'withdraw' then
    select snapshot_hash into fingerprint from public.fm_day_proposals where user_id = uid and plan_date = p_date;
    if jsonb_typeof(p_snapshot) is distinct from 'object'
      or p_snapshot - array['actionId','taskId'] <> '{}'
      or p_snapshot ? 'actionId' and p_snapshot ? 'taskId'
      or p_snapshot ? 'actionId' and p_snapshot->>'actionId' is null
      or p_snapshot ? 'taskId' and p_snapshot->>'taskId' is null then return changed; end if;
    target := (p_snapshot->>'actionId')::uuid;
    target_task := (p_snapshot->>'taskId')::uuid;
    if target_task is not null then
      if not exists (select from jsonb_array_elements((prior->'slots') || approved) s
        where (s->>'taskId')::uuid = target_task) then return changed; end if;
      withdrawn_tasks := withdrawn_tasks || to_jsonb(target_task);
    elsif target is not null then
      if not exists (select from jsonb_array_elements((prior->'slots') || approved) s
        where (s->>'actionId')::uuid = target) then return changed; end if;
      withdrawn := withdrawn || to_jsonb(target);
    end if;
    select coalesce(jsonb_agg(s),'[]') into slots from jsonb_array_elements(prior->'slots') s
      where (target is not null and (s->>'actionId')::uuid <> target)
        or (target_task is not null and (s->>'taskId')::uuid <> target_task);
    select coalesce(jsonb_agg(s),'[]') into approved from jsonb_array_elements(approved) s
      where (target is not null and (s->>'actionId')::uuid <> target)
        or (target_task is not null and (s->>'taskId')::uuid <> target_task);
    update public.fm_placements set outcome = 'dropped'
      where user_id = uid and plan_date = p_date and outcome = 'pending' and placed_at > clock_timestamp()
        and (target is null or step_id = target) and (target_task is null or task_id = target_task);
    result := prior || jsonb_build_object(
      'remainingMinutes',(prior->>'remainingMinutes')::int + coalesce((select sum(((s->>'end')::bigint - (s->>'start')::bigint)/60000)
        from jsonb_array_elements(prior->'slots') s where (target is null or (s->>'actionId')::uuid = target)
          and (target_task is null or (s->>'taskId')::uuid = target_task)),0),
      'state',case when target is null and target_task is null then 'withdrawn' else 'draft' end,
      'version',revision,'slots',slots,'approvedSlots',approved,'withdrawn',withdrawn,'withdrawnTasks',withdrawn_tasks,
      'approvedVersion',case when target is not null or target_task is not null then prior->'approvedVersion' end);
  else
    if p_snapshot->>'timeZone' is distinct from 'Asia/Tokyo' or coalesce(p_snapshot->>'inputVersion','') !~ '^[0-9a-f]{64}$'
      or jsonb_typeof(slots) is distinct from 'array' or jsonb_typeof(p_snapshot->'versions') is distinct from 'array'
      or (p_action <> 'draft' and prior->>'inputVersion' is distinct from p_snapshot->>'inputVersion')
      then return stale; end if;
    perform 1 from public.fm_profiles where user_id = uid
      and wake_minutes = (p_snapshot#>>'{profile,wake}')::int and bedtime_minutes = (p_snapshot#>>'{profile,bedtime}')::int
      and ai_consent_version is not distinct from p_snapshot#>>'{profile,consentVersion}'
      and ai_consent_at is not distinct from (p_snapshot#>>'{profile,consentAt}')::timestamptz for share;
    if not found then return stale; end if;
    perform 1 from public.fm_tasks where user_id = uid and status = 'open' order by id for share;
    if exists (
      select from (select id, updated_at from public.fm_tasks where user_id = uid and status = 'open') t
        full join jsonb_to_recordset(p_snapshot->'versions') v(id uuid, updated_at timestamptz) on t.id = v.id
        where t.id is null or v.id is null or v.updated_at is distinct from t.updated_at
    ) then return stale; end if;
    if p_action = 'approve' and (prior->>'state' <> 'draft' or slots is distinct from prior->'slots'
      or not exists (select from public.fm_day_proposals where user_id = uid and plan_date = p_date
        and snapshot_hash = fingerprint)) then return changed; end if;
    if exists (select from jsonb_array_elements(slots) s
      group by s->>'id' having count(*) > 1) or exists (
        select from (select (s->>'start')::bigint as starts, lag((s->>'end')::bigint) over (order by (s->>'start')::bigint) as last_end
          from jsonb_array_elements(slots) s) ordered where starts < last_end
    ) then return protected; end if;
    if p_action = 'adjust' and exists (
      select from jsonb_array_elements(prior->'slots') a full join jsonb_array_elements(slots) b on a->>'id' = b->>'id'
      where (a - 'start' - 'end') is distinct from (b - 'start' - 'end')
        or (a <> b and ((a->>'fixed')::boolean or (a->>'start')::bigint <= clock_ms))
    ) then return protected; end if;
    if exists (
      select from jsonb_to_recordset(slots) s("taskId" uuid,"actionId" uuid,"start" bigint,"end" bigint,fixed boolean)
      left join public.fm_task_steps a on a.user_id = uid and a.task_id = s."taskId" and a.id = s."actionId"
      left join public.fm_tasks t on t.user_id = uid and t.id = s."taskId" and t.status = 'open'
      where a.id is null or a.done_at is not null or t.id is null or withdrawn ? s."actionId"::text
        or withdrawn_tasks ? s."taskId"::text
        or s."start" is null or s."end" is null or s."end" <= s."start" or s.fixed is null
        or fm_private.group_plan_day(to_timestamp(s."start"/1000.0)) <> p_date
        or fm_private.group_plan_day(to_timestamp((s."end"-1)/1000.0)) <> p_date
        or (s.fixed and t.planned_at is distinct from to_timestamp(s."start"/1000.0))
        or (not s.fixed and p_action <> 'draft' and s."start" < clock_ms)
    ) then return protected; end if;
    if exists (select from jsonb_array_elements(slots) s
        join public.fm_focus_sessions f on f.user_id = uid and f.step_id = (s->>'actionId')::uuid and f.ended_at is null
        where p_action <> 'draft' and not (s->>'fixed')::boolean) then return protected; end if;
    if p_action = 'approve' then
      -- 旧関数は invoker。definer から呼ぶ前に、配置・見通し・先の日の全 ID を本人内で照合する。
      if jsonb_typeof(p_snapshot->'p_outlooks') is distinct from 'array'
        or jsonb_typeof(p_snapshot->'p_placements') is distinct from 'array'
        or jsonb_array_length(p_snapshot->'p_placements') <> jsonb_array_length(slots)
        or exists (
          select from jsonb_to_recordset(p_snapshot->'p_placements')
            p(task_id uuid,step_id uuid,part_index int,placed_at timestamptz,planned_minutes int,agreed boolean)
          full join jsonb_array_elements(slots) s on s->>'id' = p.step_id || '/' || p.part_index || '/'
            || case when p.agreed then 'fixed' else 'work' end
          where (s->>'taskId')::uuid is distinct from p.task_id or (s->>'actionId')::uuid is distinct from p.step_id
            or (s->>'fixed')::boolean is distinct from p.agreed
            or to_timestamp((s->>'start')::bigint/1000.0) is distinct from p.placed_at
            or (s->>'end')::bigint - (s->>'start')::bigint is distinct from p.planned_minutes * 60000
        ) or exists (
          select from jsonb_array_elements((p_snapshot->'p_outlooks') || coalesce(nullif(p_snapshot->'p_assignments','null'),'[]')) x
          where not exists (select from public.fm_tasks t where t.user_id = uid and t.id = (x->>'task_id')::uuid and t.status = 'open')
            or exists (select from jsonb_array_elements(x->'actions') a where not exists
              (select from public.fm_task_steps s where s.user_id = uid and s.task_id = (x->>'task_id')::uuid and s.id = (a->>'action_id')::uuid))
        ) then return stale; end if;
      perform public.fm_record_day_decision(p_date,clock_timestamp(),p_snapshot->'p_placements',
        nullif(p_snapshot->'p_assignments','null'),p_snapshot->'p_outlooks');
      if exists (select from jsonb_to_recordset(p_snapshot->'p_placements')
          x(task_id uuid,step_id uuid,part_index int,placed_at timestamptz,planned_minutes int,agreed boolean)
        where not exists (select from public.fm_placements p where p.user_id = uid and p.plan_date = p_date
          and (p.task_id,p.step_id,p.part_index,p.placed_at,p.planned_minutes,p.agreed) =
            (x.task_id,x.step_id,x.part_index,x.placed_at,x.planned_minutes,x.agreed) and p.outcome = 'pending')) then
        raise exception 'incomplete day publication' using errcode = '40001';
      end if;
      approved := slots;
    end if;
    result := jsonb_build_object('proposalId',coalesce(prior->>'proposalId',gen_random_uuid()::text),
      'version',revision,'inputVersion',p_snapshot->>'inputVersion','date',p_date,'timeZone','Asia/Tokyo',
      'through',p_snapshot->'through','slots',slots,'remainingMinutes',p_snapshot->'remainingMinutes',
      'state',case when p_action = 'approve' then 'approved' else 'draft' end,'withdrawn',withdrawn,'withdrawnTasks',withdrawn_tasks,
      'approvedSlots',approved,'approvedVersion',case when p_action = 'approve' then to_jsonb(revision) else prior->'approvedVersion' end);
  end if;
  insert into public.fm_day_proposals as d (user_id,plan_date,proposal,snapshot_hash,sync_pending)
    values(uid,p_date,result,fingerprint,p_action in ('approve','withdraw'))
    on conflict(user_id,plan_date) do update set proposal = excluded.proposal, snapshot_hash = excluded.snapshot_hash, sync_pending = d.sync_pending or excluded.sync_pending;
  insert into fm_private.day_proposal_operations values (uid,p_operation,p_hash,result);
  return result;
end $$;
revoke all on function public.fm_read_day_proposal(date,uuid,text),
  public.fm_save_day_proposal(date,uuid,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.fm_read_day_proposal(date,uuid,text),
  public.fm_save_day_proposal(date,uuid,text,text,jsonb,jsonb) to authenticated;
commit;
