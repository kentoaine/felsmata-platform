\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000c1'), ('00000000-0000-0000-0000-0000000000c2');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c1';
do $$
declare
  colors text[] := array['#3EC5AD', '#887DDD', '#7491D0', '#C94EB9', '#E97660'];
  call uuid;
  task_item uuid;
  weight_item uuid;
  restore_item uuid;
  memory_item uuid;
  plan_item uuid;
  dup_item uuid;
  new_task uuid := gen_random_uuid();
  tasks jsonb;
  steps jsonb;
  plans jsonb;
  memories jsonb;
  weights jsonb;
  skip_weight jsonb;
begin
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'task', 'スライド') returning id into task_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '構成を省略する') returning id into weight_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '作る工程を基準に戻す') returning id into restore_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '長く覚えること') returning id into memory_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', '予定を動かす') returning id into plan_item;

  tasks := jsonb_build_array(jsonb_build_object('item_id', task_item, 'id', new_task, 'title', 'スライド', 'category', null,
    'due_at', null, 'goal', '', 'kind', 'slides', 'quantity', 20));
  steps := jsonb_build_array(jsonb_build_object('task_id', new_task, 'title', 'スライド', 'minutes', 25, 'position', 0));
  skip_weight := jsonb_build_object('item_id', weight_item, 'kind', 'slides', 'phase_key', 'material', 'multiplier', 1, 'skip', true);
  weights := jsonb_build_array(skip_weight,
    jsonb_build_object('item_id', restore_item, 'kind', 'slides', 'phase_key', 'build', 'multiplier', 1, 'skip', false));
  plans := jsonb_build_array(jsonb_build_object('item_id', plan_item, 'task_id', new_task,
    'planned_at', '2026-12-17 14:00+09', 'due_at', '2026-12-18 18:00+09'));
  memories := jsonb_build_array(
    jsonb_build_object('item_id', memory_item, 'kind', 'long', 'body', '長く覚えること', 'expires_at', null, 'category', null));
  insert into public.fm_task_kind_weights (kind, phase_key, multiplier, skip, source) values ('slides', 'build', 0.5, false, 'call');

  -- 記憶か重みのどちらか1件がなければ、何も書かずに null を返す。
  if public.fm_apply_call_review(call, array[task_item, weight_item], tasks, steps, '[]', '[]', '[]', colors, true) is not null
    then raise exception '重みの行が無い項目の反映が通った'; end if;
  if public.fm_apply_call_review(call, array[weight_item], '[]', '[]', '[]', jsonb_build_array(memories -> 0 || jsonb_build_object('item_id', weight_item)), weights, colors, true) is not null
    then raise exception '記憶と重みの両方にある項目の反映が通った'; end if;
  if public.fm_apply_call_review(call, array[task_item], tasks, steps, '[]', '[]', jsonb_build_array(skip_weight || jsonb_build_object('item_id', task_item)), colors, true) is not null
    then raise exception 'task の項目に重みが付いた反映が通った'; end if;
  if public.fm_apply_call_review(call, array[plan_item], '[]', '[]', '[]', '[]', jsonb_build_array(skip_weight || jsonb_build_object('item_id', plan_item)), colors, true) is not null
    then raise exception 'plan の項目が重みだけで通った'; end if;
  if public.fm_apply_call_review(call, array[task_item, plan_item], tasks, steps, plans,
    jsonb_build_array(jsonb_build_object('item_id', plan_item, 'kind', 'short', 'body', '予定を動かす',
      'expires_at', now() + interval '2 days')), '[]', colors, true) is not null
    then raise exception 'plan に短期記憶を付けて反映できた'; end if;
  if public.fm_apply_call_review(call, array[weight_item, gen_random_uuid()], '[]', '[]', '[]', '[]', weights, colors, true) is not null
    then raise exception '通話の項目でない ID が混ざった反映が通った'; end if;
  begin
    perform public.fm_apply_call_review(call, array[weight_item], '[]', '[]', '[]', '[]',
      jsonb_build_array(skip_weight || '{"multiplier":9}'), colors, true);
    raise exception '範囲外の倍率で反映できた';
  exception when check_violation then null;
  end;
  begin
    perform public.fm_apply_call_review(call, array[weight_item], '[]', '[]', '[]', '[]',
      jsonb_build_array(skip_weight || '{"phase_key":"*"}'), colors, true);
    raise exception '類型全体の省略で反映できた';
  exception when check_violation then null;
  end;
  if exists (select 1 from public.fm_call_items where call_id = call and accepted is not null)
    or exists (select 1 from public.fm_tasks where source = 'call')
    or exists (select 1 from public.fm_task_kind_weights where phase_key = 'material')
    or (select multiplier from public.fm_task_kind_weights where phase_key = 'build') <> 0.5
    then raise exception '失敗した反映で書き込みが残った'; end if;

  if public.fm_apply_call_review(call, array[task_item, weight_item, restore_item, memory_item, plan_item], tasks, steps, plans, memories, weights, colors, true) is distinct from 5
    then raise exception '反映した件数が違う'; end if;
  if not exists (select 1 from public.fm_tasks where id = new_task and kind = 'slides' and quantity = 20 and decompose_failed and source = 'call')
    then raise exception 'タスクに類型と量が書かれなかった'; end if;
  if not exists (select 1 from public.fm_task_kind_weights where kind = 'slides' and phase_key = 'material' and skip and multiplier = 1 and source = 'call')
    then raise exception '省略の重みが書かれなかった'; end if;
  if exists (select 1 from public.fm_task_kind_weights where kind = 'slides' and phase_key = 'build')
    then raise exception '基準に戻した重みの行が消えなかった'; end if;
  if not exists (select 1 from public.fm_tasks where id = new_task
      and planned_at = '2026-12-17 14:00+09' and due_at = '2026-12-18 18:00+09')
    then raise exception '合意した開始と締切が反映されなかった'; end if;
  if (select count(*) from public.fm_memories where call_id = call) <> 1
    or not exists (select 1 from public.fm_memories where call_id = call
      and body = '長く覚えること' and context_kind is null and context is null)
    then raise exception '通常の記憶に計画や重みが混ざった'; end if;

  -- 反映の再送では、あとから変わった重みを書き戻さない。
  update public.fm_task_kind_weights set multiplier = 2, skip = false where kind = 'slides' and phase_key = 'material';
  insert into public.fm_task_kind_weights (kind, phase_key, multiplier, skip, source) values ('slides', 'build', 0.75, false, 'call');
  if public.fm_apply_call_review(call, array[task_item, weight_item, restore_item, memory_item, plan_item], tasks, steps, plans, memories, weights, colors, true) is distinct from 5
    then raise exception '再送の件数が違う'; end if;
  if (select multiplier from public.fm_task_kind_weights where phase_key = 'material') <> 2
    or (select multiplier from public.fm_task_kind_weights where phase_key = 'build') <> 0.75
    or (select count(*) from public.fm_tasks where source = 'call') <> 1
    then raise exception '再送で重みまたはタスクを書き戻した'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', '開始と締切を動かす') returning id into plan_item;
  plans := jsonb_build_array(jsonb_build_object('item_id', plan_item, 'task_id', new_task,
    'planned_at', '2026-12-19 14:00+09', 'due_at', '2026-12-20 18:00+09'));
  if public.fm_apply_call_review(call, array[plan_item], '[]', '[]', plans, '[]', '[]', colors, true) is distinct from 1
    then raise exception 'plan 単独の承認に失敗した'; end if;
  if exists (select 1 from public.fm_memories where call_id = call)
    or not exists (select 1 from public.fm_tasks where id = new_task
      and planned_at = '2026-12-19 14:00+09' and due_at = '2026-12-20 18:00+09')
    then raise exception 'plan 単独の承認で記憶が増えたか、開始と締切が変わらなかった'; end if;
  if public.fm_apply_call_review(call, array[plan_item], '[]', '[]', plans,
    jsonb_build_array(jsonb_build_object('item_id', plan_item, 'kind', 'long', 'body', '再送')), '[]', colors, true) is not null
    then raise exception '承認済みの plan に記憶を添えて再送できた'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', 'スライド') returning id into plan_item;
  plans := jsonb_build_array(jsonb_build_object('item_id', plan_item, 'task_id', new_task,
    'task_title', 'スライド', 'planned_at', null, 'due_at', '2026-12-21 23:59+09'));
  if public.fm_apply_call_review(call, array[plan_item], '[]', '[]', plans, '[]', '[]', colors, true) is distinct from 1
    then raise exception '締切だけの承認に失敗した'; end if;
  if not exists (select 1 from public.fm_tasks where id = new_task
      and planned_at = '2026-12-19 14:00+09' and due_at = '2026-12-21 23:59+09')
    then raise exception '締切だけの変更で開始が変わったか、締切が更新されなかった'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', '時刻のない合意') returning id into plan_item;
  if public.fm_apply_call_review(call, array[plan_item], '[]', '[]', '[]', '[]', '[]', colors, true) is distinct from 1
    then raise exception 'タスクと時刻のない plan の承認に失敗した'; end if;
  if exists (select 1 from public.fm_memories where call_id = call)
    then raise exception 'タスクと時刻のない plan が記憶に入った'; end if;

  -- 同じ(類型, 工程)の重みが複数あっても、項目の順であとのものが残る。
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '短くする') returning id into dup_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '長くする') returning id into weight_item;
  if public.fm_apply_call_review(call, array[dup_item, weight_item], '[]', '[]', '[]', '[]', jsonb_build_array(
      jsonb_build_object('item_id', dup_item, 'kind', 'report', 'phase_key', 'draft', 'multiplier', 0.75, 'skip', false),
      jsonb_build_object('item_id', weight_item, 'kind', 'report', 'phase_key', 'draft', 'multiplier', 1.5, 'skip', false)), colors, true) <> 2
    then raise exception '同じ工程の重みの反映に失敗した'; end if;
  if (select count(*) from public.fm_task_kind_weights where kind = 'report') <> 1
    or (select multiplier from public.fm_task_kind_weights where kind = 'report' and phase_key = 'draft') <> 1.5
    then raise exception 'あとの重みが残らなかった'; end if;

  -- 承認しなかった項目の重みは書かず、あとで承認したときに初めて書く。
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '調べるのを省く') returning id into weight_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '朝は図書館') returning id into memory_item;
  perform public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]',
    jsonb_build_array(jsonb_build_object('item_id', memory_item, 'kind', 'long', 'body', '朝は図書館', 'expires_at', null, 'category', null)),
    jsonb_build_array(jsonb_build_object('item_id', weight_item, 'kind', 'report', 'phase_key', 'research', 'multiplier', 1, 'skip', true)),
    colors, true);
  if exists (select 1 from public.fm_task_kind_weights where kind = 'report' and phase_key = 'research')
    then raise exception '承認しなかった項目の重みが書かれた'; end if;
  if public.fm_apply_call_review(call, array[weight_item], '[]', '[]', '[]', '[]',
    jsonb_build_array(jsonb_build_object('item_id', weight_item, 'kind', 'report', 'phase_key', 'research', 'multiplier', 1, 'skip', true)),
    colors, true) <> 1
    then raise exception 'あとから承認した重みの反映に失敗した'; end if;
  if not exists (select 1 from public.fm_task_kind_weights where kind = 'report' and phase_key = 'research' and skip)
    then raise exception 'あとから承認した重みが書かれなかった'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title, detail)
    values (call, 'memory', '朝の電話を止める', '{"callRule":{"kind":"stopMorning"}}') returning id into memory_item;
  insert into public.fm_call_items (call_id, item_group, title, detail)
    values (call, 'memory', '夜の電話を止める', '{"callRule":{"kind":"stopEvening"}}') returning id into dup_item;
  if public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]',
    jsonb_build_array(memories -> 0 || jsonb_build_object('item_id', memory_item)), '[]', colors, true) is not null
    then raise exception '電話の規則を自由文の記憶にできた'; end if;
  for attempt in 1..2 loop
    if public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]', '[]', '[]', colors, true) is distinct from 1
      then raise exception '電話の規則の承認か再送に失敗した'; end if;
  end loop;
  if (select accepted from public.fm_call_items where id = memory_item) is distinct from true
    or (select accepted from public.fm_call_items where id = dup_item) is distinct from false
    or exists (select 1 from public.fm_memories where call_id = call)
    then raise exception '電話の規則の承認結果が一致しない'; end if;

  insert into public.fm_calls (kind, missed_call) values ('manual', '{"kind":"morning","weekday":3,"at":1}') returning id into call;
  begin
    update public.fm_calls set missed_call = missed_call || '{"text":"本文"}'::jsonb where id = call;
    raise exception '質問に自由文を追加できた';
  exception when check_violation then null;
  end;
  begin
    update public.fm_calls set kind = 'nudge' where id = call;
    raise exception '取りかかりの電話に未応答を関連付けられた';
  exception when check_violation then null;
  end;
  insert into public.fm_call_items (call_id, item_group, title, detail)
    values (call, 'memory', '火曜の朝の電話を30分おそくする',
      '{"callRule":{"kind":"missed","callKind":"morning","weekday":3,"at":1,"reason":"sleeping","preferredMinutes":null}}')
    returning id into memory_item;
  update public.fm_calls set missed_call = null where id = call;
  if public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]', '[]', '[]', colors, true) is distinct from 1
    or exists (select from public.fm_memories where call_id = call)
    then raise exception '未応答の承認が自由文の記憶と分かれていない'; end if;

  insert into public.fm_calls (kind, missed_call) values ('morning', '{"kind":"evening","weekday":3,"at":2}') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title, detail)
    values (call, 'memory', '火曜の夜の電話を21:30に近づける',
      '{"callRule":{"kind":"missed","callKind":"evening","weekday":3,"at":2,"reason":"busy","preferredMinutes":1290,"adjustsTime":true}}')
    returning id into memory_item;
  update public.fm_calls set missed_call = null where id = call;
  if public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]',
      jsonb_build_array(memories -> 0 || jsonb_build_object('item_id', memory_item)), '[]', colors, true) is not null
    then raise exception '夜の希望を自由文の記憶にできた'; end if;
  for attempt in 1..2 loop
    if public.fm_apply_call_review(call, array[memory_item], '[]', '[]', '[]', '[]', '[]', colors, true) is distinct from 1
      then raise exception '夜の時刻の承認か再送に失敗した'; end if;
  end loop;
  if (select accepted from public.fm_call_items where id = memory_item) is distinct from true
    or exists (select from public.fm_memories where call_id = call)
    then raise exception '夜の未応答の承認結果が一致しない'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title, detail)
    values (call, 'memory', '火曜の夜は寝ていた（記録だけ）',
      '{"callRule":{"kind":"missed","callKind":"evening","weekday":3,"at":3,"reason":"sleeping","preferredMinutes":null}}')
    returning id into memory_item;
  if public.fm_apply_call_review(call, '{}', '[]', '[]', '[]', '[]', '[]', colors, true) is distinct from 0
    then raise exception '夜の未応答を見送れない'; end if;
  if (select accepted from public.fm_call_items where id = memory_item) is distinct from false
    or exists (select from public.fm_memories where call_id = call)
    then raise exception '夜の未応答を見送っても承認された'; end if;
end
$$;

do $$
declare
  call uuid;
  added uuid;
  plan uuid;
  original uuid;
  created uuid := gen_random_uuid();
  agreed timestamptz := '2026-12-10 10:00+09';
  moved timestamptz := '2026-12-09 15:00+09';
  target uuid;
begin
  insert into public.fm_tasks(title) values ('図版を作る') returning id into original;
  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title) values (call, 'task', '図版を作る') returning id into added;
  if public.fm_apply_call_review(call, array[added], jsonb_build_array(jsonb_build_object(
    'item_id', added, 'id', created, 'title', '図版を作る', 'planned_at', agreed, 'due_at', '2026-12-11 23:59+09')),
    '[]', '[]', '[]', '[]', '{}', true) is distinct from 1 then raise exception '新規タスクを承認できない'; end if;
  if not exists (select from public.fm_tasks where id = created and planned_at = agreed and due_at = '2026-12-11 23:59+09')
    then raise exception '新規タスク自身の開始と締切を保存できない'; end if;

  foreach target in array array[null::uuid, original] loop
    insert into public.fm_calls(kind) values ('manual') returning id into call;
    insert into public.fm_call_items(call_id, item_group, title) values (call, 'plan', '図版を作る') returning id into plan;
    perform public.fm_apply_call_review(call, array[plan], '[]', '[]', jsonb_build_array(jsonb_build_object(
      'item_id', plan, 'task_id', target, 'task_title', '図版を作る', 'planned_at', moved)), '[]', '[]', '{}', true);
    if (select planned_at from public.fm_tasks where id = original) is distinct from (case when target is not null then moved end)
      or (select planned_at from public.fm_tasks where id = created) is distinct from agreed
      then raise exception '同名のタスクをIDで区別できない'; end if;
  end loop;

  perform public.fm_complete_task(original, '{"title":"図版を作る"}');
  if (select planned_at from public.fm_tasks where id = original) is distinct from moved
    then raise exception '開始を指定しない編集と完了で合意が消えた'; end if;
  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title) values (call, 'plan', '図版を作る') returning id into plan;
  perform public.fm_apply_call_review(call, array[plan], '[]', '[]', jsonb_build_array(jsonb_build_object(
    'item_id', plan, 'task_title', '図版を作る', 'planned_at', moved)), '[]', '[]', '{}', true);
  if (select planned_at from public.fm_tasks where id = created) is distinct from moved
    then raise exception '旧形式の題名だけの合意で未完了が1件でも開始を更新できない'; end if;
end $$;

-- 別の利用者の重みには触れない。
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
do $$
declare
  colors text[] := array['#3EC5AD'];
  call uuid;
  item uuid;
begin
  if exists (select 1 from public.fm_task_kind_weights) then raise exception '別の利用者の重みが見える'; end if;
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '基準に戻す') returning id into item;
  perform public.fm_apply_call_review(call, array[item], '[]', '[]', '[]', '[]', jsonb_build_array(
    jsonb_build_object('item_id', item, 'kind', 'slides', 'phase_key', 'material', 'multiplier', 1, 'skip', false)), colors, true);
end
$$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true);
do $$
begin
  if not exists (select 1 from public.fm_task_kind_weights where kind = 'slides' and phase_key = 'material')
    then raise exception '別の利用者の基準に戻す操作で重みが消えた'; end if;
end
$$;

do $$
declare
  call uuid;
  old_id uuid;
  gone_id uuid;
  other_id uuid;
  adds uuid;
  edits uuid;
  removes uuid;
  ignored uuid;
  change text;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  insert into public.fm_memories(kind, body) values ('long', '前の教材') returning id into other_id;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true);
  insert into public.fm_calls(kind) values ('morning') returning id into call;
  insert into public.fm_memories(kind, body) values ('long', '前の教材') returning id into old_id;
  insert into public.fm_memories(kind, body) values ('long', '終わった授業') returning id into gone_id;
  insert into public.fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','追加分','{"memoryChange":{"action":"add"}}') returning id into adds;
  insert into public.fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','見送り','{"memoryChange":{"action":"add"}}') returning id into ignored;
  insert into public.fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','新しい教材',jsonb_build_object('memoryChange', jsonb_build_object('action','update','id',old_id,'before','前の教材'))) returning id into edits;
  insert into public.fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','終わった授業',jsonb_build_object('memoryChange', jsonb_build_object('action','remove','id',gone_id,'before','終わった授業'))) returning id into removes;
  foreach change in array array['update','remove'] loop
    update public.fm_call_items set detail = jsonb_build_object('memoryChange',
      jsonb_build_object('action',change,'id',other_id,'before','前の教材')) where id = ignored;
    if public.fm_apply_call_review(call,array[adds,ignored],'[]','[]','[]','[]','[]','{}',true) is not null
      then raise exception '他人の記憶を指定できた'; end if;
  end loop;
  update public.fm_memories set body = '別端末で変更' where id = old_id;
  if public.fm_apply_call_review(call,array[adds,edits,removes],'[]','[]','[]','[]','[]','{}',true) is not null
    or exists (select 1 from public.fm_memories where call_id = call)
    then raise exception '古い案が一部でも反映された'; end if;
  update public.fm_memories set body = '前の教材' where id = old_id;
  for attempt in 1..2 loop
    if public.fm_apply_call_review(call,array[adds,edits,removes],'[]','[]','[]','[]','[]','{}',true) is distinct from 3
      then raise exception '承認か再送が失敗した'; end if;
  end loop;
  if (select count(*) from public.fm_memories where call_id = call) <> 2
    or (select body from public.fm_memories where id = old_id) is distinct from '新しい教材'
    or exists (select 1 from public.fm_memories where id = gone_id)
    or (select accepted from public.fm_call_items where id = ignored) is distinct from false
    then raise exception '選んだ記憶の反映結果が違う'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  if (select body from public.fm_memories where id = other_id) is distinct from '前の教材'
    then raise exception '他人の記憶に影響した'; end if;
end
$$;

-- 候補の採否と、新しいタスクのプロジェクト。
do $$
declare
  call uuid;
  taken uuid;
  opened uuid;
  dropped uuid;
  silent uuid;
  gone uuid;
  others uuid;
  adopts uuid;
  fills uuid;
  drops uuid;
  drops_open uuid;
  ignored uuid;
  added uuid;
  invalid uuid;
  change text;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  insert into public.fm_tasks(title,status) values ('他人の候補','inbox') returning id into others;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true);
  insert into public.fm_tasks(title,status,due_at,project) values ('有機化学レポート','inbox','2026-12-20 18:00+09','講義') returning id into taken;
  insert into public.fm_tasks(title,status,project) values ('英語スライド','open','英語') returning id into opened;
  insert into public.fm_tasks(title,status) values ('名簿の確認','inbox') returning id into dropped;
  insert into public.fm_tasks(title,status) values ('部室の片づけ','inbox') returning id into silent;
  insert into public.fm_tasks(title,status) values ('消えた候補','inbox') returning id into gone;
  update public.fm_tasks set decompose_failed = false where id in (taken, opened);
  insert into public.fm_calls(kind) values ('intake') returning id into call;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','有機化学レポート',
    jsonb_build_object('intake','adopt','taskId',taken,'startAt','2026-12-18T10:00:00+09:00','dueAt',null)) returning id into adopts;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','英語スライド',
    jsonb_build_object('intake','adopt','taskId',opened,'dueAt','2026-12-22T18:00:00+09:00')) returning id into fills;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','名簿の確認',
    jsonb_build_object('intake','drop','taskId',dropped)) returning id into drops;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','英語スライド',
    jsonb_build_object('intake','drop','taskId',opened)) returning id into drops_open;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','部室の片づけ',
    jsonb_build_object('intake','drop','taskId',silent)) returning id into ignored;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'task','展示の図版',
    '{"project":"秋の展示"}') returning id into added;

  -- 他人の候補、消えた候補、決まりに無い採否が混ざれば、ほかの項目も反映しない。
  delete from public.fm_tasks where id = gone;
  foreach change in array array[others::text, gone::text, 'unknown'] loop
    insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','無効な採否',
      jsonb_build_object('intake',case change when 'unknown' then change else 'adopt' end,
        'taskId',case change when 'unknown' then taken::text else change end)) returning id into invalid;
    begin
      perform public.fm_apply_call_review(call,array[drops,invalid],'[]','[]','[]','[]','[]','{}',true);
      raise exception '無効な採否を反映できた';
    exception when sqlstate 'PT409' then null;
    end;
    delete from public.fm_call_items where id = invalid;
  end loop;
  if not exists (select from public.fm_tasks where id = dropped and status = 'inbox')
    then raise exception '失敗した反映で候補が消えた'; end if;

  for attempt in 1..2 loop
    if public.fm_apply_call_review(call,array[adopts,fills,drops,drops_open,added],
      jsonb_build_array(jsonb_build_object('item_id',added,'id',added,'title','展示の図版')),'[]','[]','[]','[]','{}',true) is distinct from 5
      then raise exception '採否の承認か再送に失敗した'; end if;
  end loop;
  if not exists (select from public.fm_tasks where id = taken and status = 'open' and decompose_failed and completed_at is null
      and planned_at = '2026-12-18 10:00+09' and due_at = '2026-12-20 18:00+09' and project = '講義')
    then raise exception '引き受けた候補が、元の締切とプロジェクトを保って未完了にならない'; end if;
  if not exists (select from public.fm_tasks where id = opened and status = 'open' and not decompose_failed
      and due_at = '2026-12-22 18:00+09' and project = '英語')
    then raise exception '先に引き受けたタスクに締切だけを足せないか、見送りで消えた'; end if;
  if exists (select from public.fm_tasks where id = dropped)
    or not exists (select from public.fm_tasks where id = silent and status = 'inbox')
    or (select accepted from public.fm_call_items where id = ignored) is distinct from false
    then raise exception '承認した見送りだけが候補から外れていない'; end if;
  if not exists (select from public.fm_tasks where id = added and status = 'open' and project = '秋の展示')
    then raise exception '新しいタスクにプロジェクトが入らない'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  if not exists (select from public.fm_tasks where id = others and status = 'inbox')
    then raise exception '他人の候補に影響した'; end if;
end
$$;

do $$
declare
  call uuid;
  task uuid;
  candidate uuid;
  ignored uuid;
  other_task uuid;
  change uuid;
  adopt uuid;
  skip uuid;
  stale uuid;
  original timestamptz := '2026-12-29 18:00+09';
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  insert into public.fm_tasks(title) values ('別の人の原稿') returning id into other_task;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true);
  insert into public.fm_tasks(title) values ('原稿') returning id into task;
  insert into public.fm_tasks(title,status,due_at) values ('図版','inbox',original) returning id into candidate;
  insert into public.fm_tasks(title) values ('見送り') returning id into ignored;
  insert into public.fm_calls(kind) values ('intake') returning id into call;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','原稿',
    jsonb_build_object('taskId',task,'noDeadline',jsonb_build_object('previousDueAt',null))) returning id into change;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','図版',
    jsonb_build_object('taskId',candidate,'intake','adopt','noDeadline',jsonb_build_object('previousDueAt',original))) returning id into adopt;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','見送り',
    jsonb_build_object('taskId',ignored,'noDeadline',jsonb_build_object('previousDueAt',null))) returning id into skip;
  if exists (select from public.fm_tasks where id in (task,candidate,ignored) and no_deadline_confirmed)
    then raise exception '承認前に締切なしを反映した'; end if;
  insert into public.fm_call_items(call_id,item_group,title,detail) values (call,'plan','別の人の原稿',
    jsonb_build_object('taskId',other_task,'noDeadline',jsonb_build_object('previousDueAt',null))) returning id into stale;
  begin
    perform public.fm_apply_call_review(call,array[change,stale],'[]','[]','[]','[]','[]','{}',true);
    raise exception '別の人のタスクに締切なしを反映できた';
  exception when sqlstate 'PT409' then null;
  end;
  update public.fm_tasks set due_at=original where id=ignored;
  begin
    perform public.fm_apply_call_review(call,array[change,skip],'[]','[]','[]','[]','[]','{}',true);
    raise exception '確認中に設定された締切を上書きできた';
  exception when sqlstate 'PT409' then null;
  end;
  if exists (select from public.fm_tasks where id=task and no_deadline_confirmed)
    then raise exception '承認に失敗した変更の一部が残った'; end if;
  for attempt in 1..2 loop
    if public.fm_apply_call_review(call,array[change,adopt],'[]','[]','[]','[]','[]','{}',true) is distinct from 2
      then raise exception '締切なしの承認か再送に失敗した'; end if;
  end loop;
  if (select count(*) from public.fm_tasks where id in (task,candidate) and status='open' and no_deadline_confirmed and due_at is null) <> 2
    or not exists (select from public.fm_tasks where id=ignored and not no_deadline_confirmed and due_at=original)
    then raise exception '承認した作業と引き受けた候補だけに締切なしが付かない'; end if;
  update public.fm_tasks set due_at=original where id=task;
  update public.fm_tasks set due_at=null where id=task;
  perform public.fm_apply_call_review(call,array[change,adopt],'[]','[]','[]','[]','[]','{}',true);
  if exists (select from public.fm_tasks where id=task and no_deadline_confirmed)
    then raise exception '締切設定後に古い締切なしの印が復活した'; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true);
  if exists (select from public.fm_tasks where id in (task,candidate))
    or not exists (select from public.fm_tasks where id=other_task and not no_deadline_confirmed)
    then raise exception '別の人の締切なしの印を読めたか変更した'; end if;
end
$$;

set local role anon;
do $$
begin
  if has_column_privilege(current_user, 'public.fm_tasks', 'no_deadline_confirmed', 'select,insert,update')
    then raise exception 'anon に締切なしの列の権限がある'; end if;
  if has_function_privilege(current_user, 'public.fm_apply_call_review(uuid,uuid[],jsonb,jsonb,jsonb,jsonb,jsonb,text[],boolean)', 'execute') then
    raise exception 'anon に反映の実行権限がある';
  end if;
end
$$;
rollback;
select 'call review ok' as result;
