# 削除の候補（承認待ち。何も消していない）

作成: 2026-12-07。旧リポジトリ `FELSMATA-app` の SQL と Worker の設定から名前を拾った一覧。**本番の中身と突き合わせてはいない**（夜のあいだ secret-broker が止まっていて、本番を見られなかった）。消す前に、本番に実在するか、行が入っているかを確かめる。

## 注意: 同じ Supabase を FELSTUNING も使っている

プロジェクト `yxqccwkucrmpemuzsghv` には、旧 FELSMATA アプリのテーブルのほかに、FELSTUNING（FELSFIX-app）と life-web のテーブルが同居している。FELSTUNING は並行して残す方針なので、下の「残す」は消さない。

## 消してよい候補（旧 FELSMATA アプリだけが使っていたもの）

新しいアプリは `fm_` で始まるテーブルだけを使う。旧アプリの配信を止めると決めたあとなら、次は使われなくなる。

Supabase のテーブル（`felsmata_` で始まる 24 個）:

`felsmata_call_budgets` `felsmata_call_rewards` `felsmata_calls` `felsmata_character` `felsmata_context_facts` `felsmata_daily_missions` `felsmata_daily_plans` `felsmata_deliveries` `felsmata_devices` `felsmata_event_labels` `felsmata_health_daily` `felsmata_interventions` `felsmata_meals` `felsmata_memory_migrations` `felsmata_oura_connections` `felsmata_oura_daily` `felsmata_plan_operations` `felsmata_plan_targets` `felsmata_private` `felsmata_profiles` `felsmata_records` `felsmata_task_plan_baselines` `felsmata_task_work_logs` `felsmata_tasks`

（`felsmata_private` はスキーマ名の可能性がある。）

Cloudflare:

- Worker `felsmata-worker`（Durable Object: `UserScheduler` `DailyReflection` `MaintenanceScheduler` `SplitCallSession` `SplitVoiceQuota`）
- Worker `felsmata-apns-probe`
- Queue `felsmata-jobs`

ElevenLabs:

- 旧アプリ用のエージェント（新しいエージェントで通話が確かめられたあと）

## 消す前に決めること

- 旧アプリ（TestFlight の 0.1 系）を使っている人が残っていないか。残っているあいだは、旧 Worker と旧テーブルを消すと旧アプリが動かなくなる。
- 旧テーブルのデータを書き出して残すか。新しいアプリには移していない。

## 残す（消さない）

- `ft_` で始まるテーブル、`life_` `daytune_` `even_g2_` `mvp_` で始まるテーブル、`profiles` `subscriptions` `oura_connections` `consents` `actions` など接頭辞のないテーブル: FELSTUNING と life-web のもの。
- Worker `felstuning-life` `felstuning-life-preview`。
- Supabase の認証の利用者（`auth.users`）: 新しいアプリも同じ利用者でサインインする。
