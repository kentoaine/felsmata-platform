\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000c3');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c3';
set local test.contexts = :'contexts';

do $$
declare
  examples jsonb := current_setting('test.contexts')::jsonb;
  call uuid;
  proposal uuid;
  additional uuid;
  original uuid;
  saved public.fm_memories;
begin
  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', '家では重い作業が進まない',
      jsonb_build_object('memoryChange', (examples -> 'place') || '{"action":"add"}')) returning id into proposal;
  if public.fm_apply_call_review(call, array[proposal], '[]', '[]', '[]', '[]', '[]', '{}', true) is distinct from 1
    then raise exception '場所の追加に失敗した'; end if;
  select * into strict saved from public.fm_memories where call_id = call;
  if saved.kind <> 'long' or saved.context_kind is distinct from 'place'
    or saved.context is distinct from examples #> '{place,context}'
    then raise exception '追加した場所の情報が違う'; end if;
  original := saved.id;

  insert into public.fm_calls(kind) values ('evening') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', '月曜と水曜は夜から翌1時まで重い作業が進む',
      jsonb_build_object('memoryChange', (examples -> 'time') ||
        jsonb_build_object('action', 'update', 'id', original, 'before', saved.body))) returning id into proposal;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', '下書きは図から始める',
      jsonb_build_object('memoryChange', (examples -> 'way') || '{"action":"add"}')) returning id into additional;
  update public.fm_memories set body = '別の端末で変更した本文' where id = original;
  if public.fm_apply_call_review(call, array[proposal, additional], '[]', '[]', '[]', '[]', '[]', '{}', true) is not null
    then raise exception '変更前の本文が違うのに承認できた'; end if;
  if exists (select 1 from public.fm_memories where call_id = call)
    or exists (select 1 from public.fm_call_items where call_id = call and accepted is not null)
    or not exists (select 1 from public.fm_memories where id = original and body = '別の端末で変更した本文'
      and context_kind = 'place' and context = saved.context)
    or exists (select 1 from public.fm_calls where id = call and ended_at is not null)
    then raise exception '衝突した承認の一部が反映された'; end if;

  update public.fm_memories set body = saved.body where id = original;
  for attempt in 1..2 loop
    if public.fm_apply_call_review(call, array[proposal, additional], '[]', '[]', '[]', '[]', '[]', '{}', true) is distinct from 2
      then raise exception '更新または再送に失敗した'; end if;
  end loop;
  select * into strict saved from public.fm_memories where id = original;
  if saved.call_id is distinct from call or saved.context_kind is distinct from 'time'
    or saved.context is distinct from examples #> '{time,context}'
    or saved.body <> '月曜と水曜は夜から翌1時まで重い作業が進む'
    or (select count(*) from public.fm_memories where call_id = call and context_kind = 'way' and context is null) <> 1
    then raise exception '日をまたぐ時間帯の更新か進め方の追加結果が違う'; end if;

  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', 'ゼミは水曜3限', jsonb_build_object('memoryChange', (examples -> 'fact') ||
        jsonb_build_object('action', 'update', 'id', original, 'before', saved.body))) returning id into proposal;
  perform public.fm_apply_call_review(call, array[proposal], '[]', '[]', '[]', '[]', '[]', '{}', true);
  if not exists (select 1 from public.fm_memories where id = original and body = 'ゼミは水曜3限'
    and context_kind = 'fact' and context is null)
    then raise exception '事実への変更後も時間帯が残った'; end if;
end
$$;
do $$
declare
  original uuid; review uuid; proposal uuid; new_id uuid; legacy uuid; detail jsonb;
  previous text := '午前は重い作業を避ける';
  shape jsonb := '{"contextKind":"time","context":{"startMinute":420,"endMinute":720,"stance":"suits","load":"heavy","weekdays":null}}';
  observed timestamptz := '2026-11-20T07:00:00+09:00';
begin
  insert into public.fm_memories(kind, body, context_kind, context)
    values ('long', previous,'time', (shape->'context') || '{"stance":"avoid"}') returning id into original;
  insert into public.fm_calls(kind,started_at) values ('manual',observed) returning id into review;
  detail := jsonb_build_object(
    'memoryChange', shape || jsonb_build_object('action','update','id',original,'before',previous),
    'memoryInfo', jsonb_build_object('basis','said','confidence',86,'replacement',
      jsonb_build_object('relation','contradicts','target','memory','id',original,'before',previous)));
  insert into public.fm_call_items(call_id,item_group,title,detail)
    values (review,'memory','午前は重い作業を進めたい', detail) returning id into proposal;
  if not exists (select from public.fm_memories where id = original) then raise exception '承認前に置換'; end if;
  for k in 1..2 loop
    if public.fm_apply_call_review(review,array[proposal],'[]','[]','[]','[]','[]','{}',true) is distinct from 1
      then raise exception '置換の承認・再送'; end if;
  end loop;
  select id into strict new_id from public.fm_memories where call_id = review and source = 'call' and basis = 'said'
    and confidence = 86 and observed_at = observed and confirmed_at is not null and context_kind='time'
    and context = shape->'context';
  if exists (select from public.fm_memories where id = original) then raise exception '矛盾した古い行を取得できた'; end if;
  set local role postgres;
  if not exists (select from public.fm_memories where id = original and superseded_by = new_id and superseded_at is not null)
    then raise exception '通話から置換した履歴が無い'; end if;
  set local role authenticated;
  insert into public.fm_calls(kind,started_at) values ('manual',observed) returning id into review;
  insert into public.fm_call_items(call_id,item_group,title,detail)
    values (review,'memory','朝が進む',jsonb_build_object('lasting',true,'memoryInfo',shape)) returning id into legacy;
  perform public.fm_apply_call_review(review, array[legacy],'[]','[]','[]',
    jsonb_build_array(jsonb_build_object('item_id',legacy,'kind','long','body','朝が進む')),'[]','{}',true);
  if not exists (select from public.fm_memories where call_id=review and context_kind='time' and context = shape->'context'
    and observed_at=observed) then raise exception '通常の抽出が時間帯の好みにならない'; end if;
end $$;

rollback;
select 'life context ok' as result;
