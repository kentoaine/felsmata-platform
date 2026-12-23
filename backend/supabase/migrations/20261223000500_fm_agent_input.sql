-- 接続した AI から届いた物のうち、この時刻以降の分は確認を待たずに使う。空なら1件ずつ確かめる。
-- 既存の行は適用した時刻になるので、確認待ちのまま残っている物を後から使い始めない。
alter table public.fm_profiles add column agent_input_since timestamptz default now();
