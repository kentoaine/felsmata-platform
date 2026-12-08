-- 今日の余裕の目安に、軸ごとの段階（睡眠・回復の傾向・予定）を足す。
-- 段階は iPhone の推定器が決めた列挙だけで、睡眠時間・心拍・HRV などの値は入れない。
-- high = 余裕がある側、mid = 真ん中、low = 余裕が少ない側。記録が足りない軸は null。
alter table public.fm_condition_daily
  add column sleep_band text check (sleep_band in ('high', 'mid', 'low')),
  add column recovery_band text check (recovery_band in ('high', 'mid', 'low')),
  add column schedule_band text check (schedule_band in ('high', 'mid', 'low')),
  add constraint fm_condition_daily_band_has_score check (
    (sleep_band is null or sleep_score is not null)
    and (recovery_band is null or recovery_score is not null)
    and (schedule_band is null or schedule_score is not null)
  );
