-- 集中ブロックをいつ置いたか、その時の負荷、やったか、いつやったかを記録する。
-- これらは行動の記録であり、健康の実測値は含まない。
create table public.fm_placements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_date date not null,
  task_id uuid not null references public.fm_tasks (id) on delete cascade,
  step_id uuid not null references public.fm_task_steps (id) on delete cascade,
  load text not null check (load in ('light', 'normal', 'heavy')),
  placed_at timestamptz not null,
  outcome text not null default 'pending' check (outcome in ('pending', 'done', 'missed')),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  check ((outcome = 'done') = (done_at is not null)),
  unique (user_id, step_id, plan_date)
);
create index fm_placements_user_date on public.fm_placements (user_id, plan_date desc);

do $$
declare
  t text;
begin
  foreach t in array array['fm_placements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t || '_own', t
    );
  end loop;
end
$$;

-- 外部キーだけでは、別の利用者のステップや親の異なるタスクを参照できてしまう。
create policy fm_placements_own_step on public.fm_placements as restrictive for all to authenticated
  using (true) with check (exists (
    select 1 from public.fm_task_steps s join public.fm_tasks t on t.id = s.task_id
    where s.id = fm_placements.step_id and t.id = fm_placements.task_id
  ));

create function public.fm_record_placements(p_placements jsonb) returns void
language sql security invoker set search_path = '' as $$
  insert into public.fm_placements (plan_date, task_id, step_id, load, placed_at)
  select p.plan_date, p.task_id, p.step_id, p.load, p.placed_at
  from jsonb_to_recordset(p_placements) as p(
    plan_date date, task_id uuid, step_id uuid, load text, placed_at timestamptz
  )
  join public.fm_task_steps s on s.id = p.step_id and s.task_id = p.task_id
  -- 計画の計算中に完了したステップを、前の計画から pending に戻さない。
  where s.done_at is null
  order by s.id
  for share of s
  on conflict (user_id, step_id, plan_date) do update
    set placed_at = excluded.placed_at, load = excluded.load
    where fm_placements.outcome = 'pending';
$$;

create function public.fm_set_step_done(p_step_id uuid, p_done_at timestamptz, p_plan_date date)
returns setof public.fm_task_steps
language plpgsql security invoker set search_path = '' as $$
declare
  step public.fm_task_steps%rowtype;
begin
  select * into step from public.fm_task_steps where id = p_step_id for update;
  if not found then return; end if;

  -- 同じ完了通知の再送で、それより前の配置まで完了にしない。
  if step.done_at is null or p_done_at is null then
    update public.fm_task_steps set done_at = p_done_at where id = p_step_id returning * into step;
    if p_done_at is null then
      update public.fm_placements set outcome = 'pending', done_at = null
      where step_id = p_step_id and plan_date = p_plan_date and outcome <> 'pending';
    else
      update public.fm_placements set outcome = 'done', done_at = p_done_at
      where outcome = 'pending' and id = (
        select id from public.fm_placements where step_id = p_step_id and outcome = 'pending'
        order by plan_date desc limit 1
      );
    end if;
  end if;
  return next step;
end
$$;

revoke all on function public.fm_record_placements(jsonb), public.fm_set_step_done(uuid, timestamptz, date)
  from public, anon;
grant execute on function public.fm_record_placements(jsonb), public.fm_set_step_done(uuid, timestamptz, date)
  to authenticated;
