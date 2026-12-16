\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-00000000000e'), ('00000000-0000-0000-0000-00000000000f');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000e', true);

do $$
declare
  task uuid;
  old_step uuid;
  recent_task uuid;
  started timestamptz := now() - interval '2 hours';
  finished timestamptz := now() - interval '1 hour';
  invalid_pause int;
  sample record;
begin
  insert into public.fm_tasks (title, kind) values ('再分解するタスク', 'slides') returning id into task;
  insert into public.fm_task_steps (task_id, title) values (task, '入れ替える歩') returning id into old_step;

  -- 190秒のうち165秒を一時停止。終了の再送で秒数を省いても、その後に開始が届いても25秒分が残る。
  perform public.fm_upsert_focus_session(task, old_step, 2, started, null, false, 0);
  perform public.fm_upsert_focus_session(task, old_step, 2, started, started + interval '190 seconds', true, 165);
  perform public.fm_upsert_focus_session(task, old_step, 2, started, started + interval '190 seconds', true);
  perform public.fm_upsert_focus_session(task, old_step, 2, started, null, false, 0);
  if not exists (select 1 from public.fm_focus_sessions where started_at = started and paused_seconds = 165)
    then raise exception '再送で確定した一時停止時間が失われた'; end if;

  -- 途中で切り上げた27秒と、旧アプリの12分（計画2分）を加える。終了していない集中は数えない。
  perform public.fm_upsert_focus_session(task, old_step, 2, started + interval '5 minutes',
    started + interval '5 minutes 27 seconds', false, 0);
  perform public.fm_upsert_focus_session(task, old_step, 2, started + interval '10 minutes',
    started + interval '22 minutes', true);
  if not exists (select 1 from public.fm_focus_sessions where started_at = started + interval '10 minutes'
                   and paused_seconds is null)
    then raise exception '旧アプリの集中記録の paused_seconds が null でない'; end if;
  perform public.fm_upsert_focus_session(task, old_step, 2, started + interval '30 minutes', null, false);

  if exists (select 1 from public.fm_task_actuals()) then raise exception '未完了のタスクが標本に入った'; end if;
  if exists (select 1 from public.fm_task_actuals(200, 'slides')) then raise exception 'タイマーだけで学習した'; end if;
  update public.fm_tasks set status = 'done', completed_at = finished where id = task;
  delete from public.fm_task_steps where id = old_step;
  if exists (select 1 from public.fm_task_actuals()) then raise exception '見積もりがないタスクが標本に入った'; end if;
  insert into public.fm_task_steps (task_id, title, minutes) values (task, '前半', 5), (task, '後半', 10);

  -- 再分解後の見積もりは15分。実績は元の歩の (25 + 27 + 120) 秒を合算してから丸める。
  select * into strict sample from public.fm_task_actuals();
  if row(sample.task_id, sample.estimated_minutes, sample.actual_minutes, sample.sessions, sample.completed_at)
    is distinct from row(task, 15, 3, 3, finished)
    then raise exception '再分解後の集計が期待値と異なる: %', sample; end if;

  -- 見積もりの補正には完走した2回の (25 + 120) 秒だけを使う。切り上げた27秒も進行中の分も加えない。
  select * into strict sample from public.fm_task_actuals(200, 'slides');
  if row(sample.task_id, sample.estimated_minutes, sample.actual_minutes, sample.sessions)
    is distinct from row(task, 15, 2, 2) then raise exception '完走分の集計が異なる'; end if;
  update public.fm_tasks set estimate_minutes = 15, estimate_before_actuals = 10 where id = task;
  if (select estimated_minutes from public.fm_task_actuals(1, 'slides')) is distinct from 10
    or (select estimated_minutes from public.fm_task_actuals(1)) is distinct from 15
    then raise exception '補正前の分数と画面での見積もりが混ざった'; end if;

  insert into public.fm_tasks (title, kind, status, completed_at) values ('直近のタスク', 'report', 'done', now())
    returning id into recent_task;
  insert into public.fm_task_steps (task_id, title, minutes) values (recent_task, '直近の歩', 10);
  perform public.fm_upsert_focus_session(recent_task, null, 1, finished, finished + interval '1 minute', true, 60);
  select * into strict sample from public.fm_task_actuals(1);
  if sample.task_id <> task then raise exception '実績0分のタスクが直近の標本を押し出した'; end if;
  perform public.fm_upsert_focus_session(recent_task, null, 1, finished, finished + interval '1 minute', true, 30);
  select * into strict sample from public.fm_task_actuals(0);
  if sample.task_id <> recent_task or sample.actual_minutes <> 1
    then raise exception '下限1件で、直近の30秒を1分として取得できなかった'; end if;
  if (select task_id from public.fm_task_actuals(1, 'slides')) is distinct from task
    then raise exception '類型で絞る前に直近の件数で切られた'; end if;
  update public.fm_tasks set decompose_failed = true where id = recent_task;
  if exists (select from public.fm_task_actuals(200, 'report')) then raise exception '分解に失敗した見積もりを使った'; end if;
  update public.fm_tasks set decompose_failed = false where id = recent_task;
  update public.fm_focus_sessions set completed = false where task_id = recent_task;
  if exists (select from public.fm_task_actuals(200, 'report')) then raise exception '中断した集中だけで学習した'; end if;

  insert into public.fm_task_kind_weights (kind, phase_key, multiplier, source) values
    ('slides', '*', 1.5, 'call'), ('slides', '@actuals', 1.2, 'actuals');
  insert into public.fm_task_kind_weights (kind, phase_key, multiplier, source) values ('slides', '@actuals', 0.25, 'actuals')
    on conflict (user_id, kind, phase_key) do update set multiplier = excluded.multiplier;
  if not exists (select from public.fm_task_kind_weights where phase_key = '*' and multiplier = 1.5 and source = 'call')
    then raise exception '実績で通話の重みを変えた'; end if;

  foreach invalid_pause in array array[-1, 61] loop
    begin
      perform public.fm_upsert_focus_session(task, null, 1, now() - interval '1 minute', now(), true, invalid_pause);
      raise exception '不正な一時停止時間を保存できた: %', invalid_pause;
    exception when check_violation then null;
    end;
  end loop;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000f', true);
do $$
begin
  if exists (select 1 from public.fm_task_actuals()) then raise exception '他人のタスクの標本が見えている'; end if;
  if exists (select from public.fm_task_actuals(200, 'slides')) or exists (select from public.fm_task_kind_weights)
    then raise exception '他人の類型別の標本か重みが見える'; end if;
  delete from public.fm_task_kind_weights where phase_key = '@actuals';
  if found then raise exception '他人の補正を削除できた'; end if;
  begin
    insert into public.fm_task_kind_weights (user_id, kind, phase_key, multiplier, source)
      values ('00000000-0000-0000-0000-00000000000e', 'slides', '@actuals', 4, 'actuals')
      on conflict (user_id, kind, phase_key) do update set multiplier = excluded.multiplier;
    raise exception '他人の補正を上書きできた';
  exception when insufficient_privilege then null;
  end;
end
$$;
set local role anon;
do $$
begin
  if has_function_privilege(current_user, 'public.fm_task_actuals(integer,text)', 'execute')
    then raise exception 'anon が類型別の標本を読める'; end if;
end
$$;
rollback;
