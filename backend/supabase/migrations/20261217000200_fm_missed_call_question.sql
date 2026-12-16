-- 質問した通話だけに、抽出が終わるまで元の着信の識別情報を持たせる。
alter table public.fm_calls add column missed_call jsonb,
  add constraint fm_missed_call_question check (
    missed_call is null or (
      kind <> 'nudge' and jsonb_typeof(missed_call) = 'object'
      and missed_call ?& array['kind', 'weekday', 'at']
      and missed_call - array['kind', 'weekday', 'at'] = '{}'::jsonb
      and jsonb_typeof(missed_call -> 'kind') = 'string'
      and missed_call ->> 'kind' in ('morning', 'evening')
      and jsonb_typeof(missed_call -> 'weekday') = 'number' and missed_call ->> 'weekday' ~ '^[1-7]$'
      and jsonb_typeof(missed_call -> 'at') = 'number' and missed_call ->> 'at' ~ '^[0-9]{1,16}$'
    )
  );
