# 旧資産の地図

確認日: 2026-12-06。コミット・PR・件数はこの日に `git` と `gh` で確かめたもの、本番の状態は 12-05 のレポートの記載。**どれも動いているので、時間がたったら確かめ直す。** 旧リポジトリと本番環境は、本人の指示なしに変更しない。

## FELSMATA アプリ（旧）

| | |
|---|---|
| リポジトリ | `kentoaine/FELSMATA-app`、ローカルは `~/Desktop/FELSMATA-app`（作業ツリーに未コミットの変更あり） |
| `origin/main` | `5ed1150`（2026-12-04） |
| 最新の作業 | `fix/character-home-notion-task-mcp` `9a507ad`（12-05、PR #178、base は #177）。ローカルは `~/worktrees/felsmata-character-mcp` |
| TestFlight | 0.1.0 (48) = `feat/night-testflight-all` `569b99b`。0.1.0 (47) = PR #46 `9a1b570` |
| 未マージの PR | #43 通話パイプライン比較、#44 タスク管理への改定、#45 キャラクターホームへ差し戻し、#47 UI 提案モック、#173 土台と5タブ、#174 Apple Watch 録音、#175 Google Tasks・Notion 取り込み、#176 ブッチング連携、#177 TestFlight 候補、#178 キャラクター主体の今日タブとタスク MCP |
| 構成 | `native/ios/`（SwiftUI）、`apps/felsmata-worker/`（Cloudflare Worker）、`packages/felsmata-rhythm/`（計画ロジック）、`supabase/`（マイグレーション、Edge Functions）、`hardware/stackchan/`、`tools/felsmata-testflight/` |
| 識別子 | Bundle ID `com.felsmata.app`、App Group `group.com.felsmata.app`、URL スキーム `felsmata`（2026-10-31 本人決定）。Swift のモジュール名と Oura のスキームは FELSTUNING のまま |
| 本番（12-05） | Worker `felsmata-worker` は 11-19 のデプロイ。Supabase に `20261205*` のマイグレーション16本が未適用。PR #178 の配信は事前確認で停止（`~/felsmata-briefs/implementation-testflight-character-mcp.md`） |
| テスト（12-05、PR #178 の記載） | Worker 1711 件、iOS 単体 1054 件、rhythm 389 件（12-04） |
| 外部サービス | Supabase（認証・DB・RLS）、Cloudflare、OpenAI、ElevenLabs（通話）、Oura、HealthKit、Google（ログイン・カレンダー・Tasks）、Notion |

仕様の正だった文書は `docs/product/felsmata-mvp-requirements.md`（v1.4）。写しは [../../apps/felsmata/docs/sources/product/](../../apps/felsmata/docs/sources/product/)。

## ブッチング（旧）

| | |
|---|---|
| リポジトリ | `kentoaine/butchingu`、ローカルは `~/butchingu`（ブランチ `codex/claude-mock-integration`、未コミットの変更あり）。`~/Desktop/butchingu` は 10 月の古い複製 |
| `origin/main` | `8aad7e5`（2026-10-31） |
| 最新の作業 | `feat/felsmata-bridge` `fb1fca0`（12-05、PR #14）。`release/0.8.0-21` `02854b1`（11-26、PR #13）を含む |
| TestFlight | 0.7.1 (20)（11-12、内部グループ「ブッチング 本人テスト」） |
| 未マージの PR | #5 ESLint、#6 0.7.1 の基準版、#7〜#12 連携と会議登録の修正、#13 0.8.0 の統合、#14 FELSMATA 連携 v1.1 |
| 構成 | `ios/`（SwiftUI、iOS 26 以上）、`worker/`（Cloudflare Workers の API とジョブ）、`shared/`（TypeScript）、`supabase/`、`ios-mock/`（画面の参照）。`web/` と `worker/src/web/` は旧コード |
| 外部サービス | Supabase Auth（FELSMATA と共通）、Cloudflare（Workers、D1 から Postgres へ移行途中）、Slack、Google カレンダー、Oura、HealthKit、EventKit、Jev、Sarashina |

現状の説明は [../../apps/butchingu/docs/sources/README.md](../../apps/butchingu/docs/sources/README.md)。`docs/01_prd.md`〜`03_legal.md` は旧資料（README の記載）なので写していない。

## 2つをつなぐもの

- 共通なのはログイン（同じ Supabase の利用者 ID）。
- 調整 API 契約 v1.1（[../../apps/butchingu/docs/sources/felsmata-bridge-2026-12-05.md](../../apps/butchingu/docs/sources/felsmata-bridge-2026-12-05.md)）。FELSMATA-app 側は PR #176、ブッチング側は PR #14。どちらも未マージ。
- FELSMATA-app の `apps/butchingu-bridge` は FELSTUNING 時代（09-21）の差分で、ブッチングには入っていない。

## 共通の基準

| 中身 | 場所 |
|---|---|
| デザインハーネス（原則、トークン、部品、レビュー、フィードバック記録、未決事項） | `kentoaine/felsmata-design-harness`、`~/felsmata-design-harness` |
| ブランドルール | `kentoaine/FELSMATA`、`~/FELSMATA/docs/design/ブランドルール/FELSMATA_tonemanner.md` |
| 表現ガードレール | [../legal/expression-guardrails.md](../legal/expression-guardrails.md)。法務の検討資料は FELSMATA-app の `docs/legal/` |
| コード品質の決定論チェック | 旧設定の写しは [../../apps/felsmata/docs/sources/slopguard.legacy.json](../../apps/felsmata/docs/sources/slopguard.legacy.json)（計画ロジックで現在時刻・乱数を直接使わない、など） |

## 作業の記録（git 管理外）

| 場所 | 中身 |
|---|---|
| `~/felsmata-briefs` | 他のエージェントへの依頼書（`brief-*.md`）と実装レポート |
| `~/felsmata-req` | 統合要件 v1.0 の取得と解釈（12-03） |
| `~/felsmata-core-run` | 計画ロジックの一晩実装（12-04）。進捗は `PROGRESS.md` |
| `~/felsmata-features-run` | 機能一覧と判定表（12-04） |
| `~/felsmata-ui-mocks-run` | UI 提案モックとスクリーンショット（12-04） |
| `~/felsmata-harness-run` | デザインハーネス作成（12-04） |
| `~/felsmata-night-run` | 5タブへの夜間実装（12-04〜05）。`todo.json` に 120 行 |
| `~/worktrees/felsmata-*` | 作業ツリー 43 個 |

## 並行して残っているもの

- `kentoaine/FELSFIX-app`（`~/Desktop/FELSFIX-app`）: FELSTUNING。Flutter の旧アプリ。
- `~/Desktop/FELSMATA-app-worker`、`~/Desktop/FELSTUNING-lifelog-mvp`: 10 月以前の複製・試作。中身は確認していない。
