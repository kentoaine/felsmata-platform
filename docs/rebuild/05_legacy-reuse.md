# 旧コードの目録（移す候補）

作成: 2026-12-06。移すときのルールは [04_structure.md](04_structure.md)。

- 参照するコミットを固定してある。FELSMATA は `kentoaine/FELSMATA-app` の `9a507ad`（`fix/character-home-notion-task-mcp`、2026-12-05）、ブッチングは `kentoaine/butchingu` の `fb1fca0`（`feat/felsmata-bridge`、2026-12-05）。どちらも `main` には入っていない。
- 行数は `git` で数えた値（テストを除く）。**中身は精読していない。** 「移すときの注意」はファイルの並びと名前からの見立てで、移す前に読んで確かめる。
- 「移した」の列は、移した日付と PR を書く。空欄は未着手。

## 全体の大きさ

| | 中身 | 規模 |
|---|---|---|
| FELSMATA iPhone | `native/ios/FELSMATA/` | Swift 329 ファイル・約 4.1 万行。テストは 110 ファイル・約 1.9 万行 |
| FELSMATA Apple Watch | `native/ios/FELSMATAWatch/`、`FELSMATAWatchShared/` | 14 ファイル・約 1,400 行 |
| FELSMATA Worker | `apps/felsmata-worker/src/` | TypeScript 142 ファイル・約 1.8 万行 |
| 計画ロジック | `packages/felsmata-rhythm/src/` | 24 ファイル・約 3,100 行 |
| FELSMATA の DB | `supabase/migrations/` | 78 本 |
| ブッチング iPhone | `ios/Butchingu/` | Swift 38 ファイル |
| ブッチング Worker | `worker/src/`（旧 WEB を除く） | 65 ファイル |
| ブッチングの DB | `supabase/` | 移行 10 本と実行時の定義 |

## A. iPhone に移す候補（→ `apps/felsmata/`）

本人が有用と挙げたもの（Apple ヘルスケア、VoIP 通話）を先頭に置いた。

| # | 機能 | 旧パス（FELSMATA-app） | 規模 | 移すときの注意 | 移した |
|---|---|---|---|---|---|
| A1 | Apple ヘルスケアの読み取りと背景同期 | `Device/HealthReader.swift`、`HealthBackgroundSync.swift`、`DailyHealth.swift`、`SleepEpisodes.swift`、`LocalHRV.swift` | 約 770 行 | Oura の扱いが同じファイルに混ざっている（`HealthReader` に Oura の記述）。Oura を続けるかは未決 | |
| A2 | ふだんとの差の判定 | `Device/StressSignal.swift`、`StressTuning.swift` | 約 260 行 | 名前に「Stress」。表現ガードレールと [03](03_current-understanding.md) の E4 を決めてから | |
| A3 | VoIP の着信（PushKit・CallKit） | `Notifications/VoiceNotificationService.swift`、`Calls/CallKitService.swift`、`IncomingCallOutcome.swift` | 約 680 行 | 証明書と Bundle ID に結びつく。本番を引き継ぐかで変わる | 一部: トークン無効化の解除送信、期限切れ・通話中の着信の扱い（FP-20 PR3）、端末ごとの APNs 環境の登録と宛先の切り替え |
| A4 | 通話の進行と音声の接続 | `Calls/CallCoordinator.swift`（1,237 行）、`ElevenLabsVoiceTransport.swift`、`CallModels.swift`、`VoiceResponseWatchdog.swift`、`CallOutbox.swift` ほか | `Calls/` 全体で 19 ファイル・約 4,400 行 | 1ファイルが大きい。計画の変更（`PlanAdjustment`）や生活の制約まで同じフォルダにある。分けて移す | |
| A5 | 通話を控える場所の学習 | `Device/CallPlaceController.swift`、`CallPlaceLearning.swift`、`LocationProvider.swift` | 約 500 行 | 位置情報の同意と保存先を新しい方針に合わせる | |
| A6 | Apple Watch の録音から iPhone で文字起こし | `FELSMATAWatch/`、`FELSMATAWatchShared/`、`Capture/`、`Watch/` | 約 3,000 行 | PR #174 由来。実機での確認状況を先に調べる | |
| A7 | カレンダーとリマインダーの読み書き | `Calendar/`（8 ファイル） | 約 940 行 | | |
| A8 | 集中中の SNS 制限 | `Focus/`、`FELSMATAShared/FocusShieldLease.swift`、`FELSMATAFocusMonitor/` | 約 800 行 | Apple の利用許可（Family Controls）が要る | |
| A9 | ログイン（Google・Apple、Oura の認可） | `Auth/`（10 ファイル） | 約 870 行 | Supabase を引き継ぐかで変わる | |
| A10 | 通知 | `Notifications/`（VoIP を除く） | 約 1,400 行 | | |
| A11 | キャラクターの表示 | `Character/`（3 ファイル） | 約 320 行 | 画像は [../../apps/felsmata/assets/](../../apps/felsmata/assets/README.md) にある | |
| A12 | ブッチング iPhone の Apple ヘルスケアと余裕の計算 | butchingu の `ios/Butchingu/HealthKitService.swift`（136 行）、`Scoring.swift`（135 行） | 約 270 行 | 「自分のコンディションは FELSTUNING に組み込む」の対象。A1・A2 と役割が重なるので、どちらかに寄せる | |

移さない: `UIProposals/`（12 ファイル・約 2,200 行）、`SplitVoice/` の方式切り替え、`Features/` と `Home/`・`Today/`・`Tasks/` の画面（作り替えを重ねた部分。画面は新しく書く）、`Copy/` の文言（表現ガードレールに通して書き直す）。

## B. バックエンドに移す候補（→ `backend/`）

| # | 機能 | 旧パス | 規模 | 移すときの注意 | 移した |
|---|---|---|---|---|---|
| B1 | 計画ロジック（締切からの逆算、空きの保護、破綻の検知、調整の候補） | FELSMATA-app `packages/felsmata-rhythm/src/` | 24 ファイル・約 3,100 行、テスト 389 件（12-04 の記録） | 現在時刻と乱数を使わない決定論。旧 slopguard のルールごと移す。数理ソルバーに替えるかは未決（[03](03_current-understanding.md) の E11） | |
| B2 | タスクの MCP（外部 AI への出口） | FELSMATA-app `apps/felsmata-worker/src/task-mcp/`（10 ファイル）、`agents/` | | OAuth と接続キー。実際の Dots・Muse との接続は未確認。独自性の中心なので早めに確かめる | |
| B3 | タスクの取り込み（Google Tasks、Notion） | `apps/felsmata-worker/src/integrations/`（12 ファイル） | | PR #175 由来 | |
| B4 | 体調の材料から作業量を決める | `life-defense.ts`、`condition.ts`、`condition-signals.ts`、`subjective-condition.ts` | | 機能フラグつきで入っていた。フラグは持ち込まない | |
| B5 | 通話の段取り（目的、時刻、回数の上限、要約） | `call-*.ts`（10 ファイル）、`apns.ts`、`conversation.ts` | | 会話の保存先を iPhone 原則に合わせて見直す | |
| B6 | 会議の調整（共通の空き時間、候補、登録） | butchingu `worker/src/team/coordination.ts`、`meeting-matching.ts`、`meeting-availability.ts`、`meeting-roster.ts`、`google-watch.ts`、`shared/coordination.ts` | 約 1,000 行 | WEB の中心機能の1つ | |
| B7 | チームとメンバー、招待、共有範囲 | butchingu `worker/src/team/teams.ts`、`profile.ts`、`score.ts`、`score-projection.ts`、`app-teams.ts` | 約 760 行 | 「何をチームに見せるか」が決まってから | |
| B8 | Slack への連絡 | butchingu `worker/src/team/slack.ts`、`compose.ts`、`warnings.ts`、`message.ts` | 約 970 行 | 送信結果が不明なとき再送しない、という扱いを保つ | |
| B9 | 会議参加の判断と相談文 | butchingu `worker/src/team/decisions.ts`、`assistance.ts`、`feedback.ts` | 約 900 行 | Jev・Sarashina という外部モデルに依存。続けるかを決める | |
| B10 | 認証とセッション | butchingu `worker/src/team/auth.ts`、`supabase-auth.ts`、`supabase-session.ts` | 約 730 行 | iPhone アプリ向けの復旧処理を含む。WEB では要らない部分がある | |

移さない: 2つのアプリをつなぐ署名つき API（FELSMATA-app `src/butching/`、butchingu `worker/src/felsmata/`）。同じバックエンドを共有するなら、サーバーどうしの契約は要らなくなる〔AI の見立て。本人の確認が要る〕。D1 から Postgres への移行（`migration-operator.ts`、`runtime-operations.generated.ts`、`supabase/runtime/`）、旧 WEB（`web/`、`worker/src/web/`、`run.ts`、`evaluate.ts`）、FELSTUNING 時代の Edge Functions（`supabase/functions/`）、`apps/butchingu-bridge`、`apps/life-web`。

## C. WEB に移す候補（→ `apps/butchingu/`）

旧ブッチングは iPhone アプリで、いまの WEB の画面はない。旧 WEB（`web/src/`）は本人用の実験の跡で、現行の入口から届かない（旧 README の記載）。**画面は新しく書く。** 参考になるのは次の2つ。

| 中身 | 場所 |
|---|---|
| チームの画面の構成（メンバー、共有スコア、招待、連携） | butchingu `ios/Butchingu/TeamView.swift`（1,119 行）、`TeamDashboardComponents.swift`、`MeetingPlannerView.swift` |
| 画面の見本と検証の記録 | `~/butchingu/docs/ui-review/`（約 140MB） |
