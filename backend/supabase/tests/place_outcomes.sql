\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-0000000005a1'), ('00000000-0000-0000-0000-0000000005b2');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005a1', false);
insert into public.fm_tasks (title) values ('架空の発表資料');
insert into public.fm_task_steps (task_id, title)
  select id, '見出しを3つ' from public.fm_tasks where title = '架空の発表資料';

do $$
declare
  step public.fm_task_steps%rowtype;
  block jsonb;
  session_id uuid;
begin
  select s.* into strict step from public.fm_task_steps s join public.fm_tasks t on t.id = s.task_id
    where t.title = '架空の発表資料';
  block := jsonb_build_object('step_id', step.id, 'task_id', step.task_id, 'load', 'heavy',
                              'placed_at', '2026-12-21 10:30+09', 'place_kind', 'other', 'place_name', '図書館');
  perform public.fm_record_placements('2026-12-21', '2026-12-21 08:00+09', jsonb_build_array(block));
  if not exists (select 1 from public.fm_placements where step_id = step.id and place_kind = 'other' and place_name is null)
    then raise exception '配置に場所の種類だけを保存していない'; end if;

  perform public.fm_record_placements('2026-12-21', '2026-12-21 09:00+09',
    jsonb_build_array(block - 'place_kind' - 'place_name' || '{"placed_at":"2026-12-21 11:00+09"}'));
  if not exists (select 1 from public.fm_placements where step_id = step.id and place_kind is null and place_name is null
                   and placed_at = '2026-12-21 11:00+09')
    then raise exception '場所が分からない空きへの置き直しで前の場所が残った'; end if;

  perform public.fm_record_placements('2026-12-21', '2026-12-21 09:30+09',
    jsonb_build_array(block || '{"place_name":"35.68,139.76"}'));
  if exists (select from public.fm_placements where place_name is not null)
    then raise exception '配置に場所の名前や座標を保存した'; end if;

  perform public.fm_record_placements('2026-12-21', '2026-12-21 09:30+09', jsonb_build_array(block - 'place_kind'));
  if exists (select from public.fm_placements where place_name is not null or place_kind is not null)
    then raise exception '種類がない場合に場所の名前を残した'; end if;

  select id into strict session_id from public.fm_upsert_focus_session(step.task_id, step.id, 25, now() - interval '5 minutes', null, false);
  perform public.fm_set_focus_place(session_id, 'other', '図書館');
  perform public.fm_set_focus_place(session_id, 'home', null);
  if not exists (select 1 from public.fm_focus_sessions where id = session_id and place_kind = 'other' and place_name is null)
    then raise exception '始めたときの場所が後の送信で書き換わった'; end if;
  perform set_config('test.place_session_id', session_id::text, false);

  begin
    update public.fm_focus_sessions set place_kind = 'somewhere' where id = session_id;
    raise exception '決まった種類以外の場所を保存できた';
  exception when check_violation then null;
  end;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005b2', false);
do $$
declare
  session_id uuid := current_setting('test.place_session_id')::uuid;
begin
  if exists (select 1 from public.fm_placements) or exists (select 1 from public.fm_focus_sessions)
    then raise exception '別の人の配置や集中の場所が見える'; end if;
  perform public.fm_set_focus_place(session_id, 'home', null);
end
$$;

reset role;
do $$
begin
  if not exists (select 1 from public.fm_focus_sessions
                 where id = current_setting('test.place_session_id')::uuid and place_kind = 'other')
    then raise exception '別の人が集中の場所を書き換えた'; end if;
end
$$;
