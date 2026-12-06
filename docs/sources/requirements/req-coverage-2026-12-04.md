# FELSMATA 要件カバレッジ（PR #46 / TestFlight 0.1.0 (47) / commit 9a1b570）

## 1. TestFlight ビルドに入っている機能・画面・データ

判定の前提は次の4点。

- **「動く」の意味**: 端末だけで完結するか、main に既にある Worker API で動く設計のもの。main の Worker が本番で稼働しているかは、指示どおり確認していない。
- **PR #46 の実機への影響**: iOS 側の追加は予定タブの「守る時間」カード1枚だけ。Worker が `lifeDefense` を返さない限り表示されない（`native/ios/FELSMATA/Plan/PlanView.swift:95`、`apps/felsmata-worker/src/planning.ts:222`、`apps/felsmata-worker/wrangler.toml:21`）。
- **ビルド構成**: InternalBeta は release 相当（`native/ios/project.yml`）。`#if DEBUG` のプレビュー画面は入らない（`native/ios/FELSMATA/App/FELSMATAApp.swift:11`）。
- **パスの略記**: `ios/` = `native/ios/FELSMATA/`、`wk/` = `apps/felsmata-worker/src/`、`rh/` = `packages/felsmata-rhythm/src/`、`sb/` = `supabase/migrations/`。

### ログイン・オンボーディング
- Google ログイン → Supabase セッション（`ios/Auth/AuthService.swift`、`ios/Auth/GoogleAuth.swift`）。Apple ログインはない。ON-01
- 8ステップの初回質問: 呼び名、過ごし方、起床・就寝・睡眠目標、朝型夜型、困りごと、歩数目標、通知の多さ、電話を控える時間帯、通知とヘルスケアの許可（`ios/Onboarding/OnboardingView.swift`、`ios/Onboarding/OnboardingAnswers.swift`）。ON-02/04/05/07/09/10
- 回答は `POST /v1/context` で保存し、通話の文脈に渡す（`wk/index.ts:86`、`wk/conversation.ts:141`）。ME-01
- はじめてのインタビュー通話（`wk/presets.ts` の `onboarding`）。ON-07、TC-02

### ホームタブ
- キャラクターと吹き出しで「いまやること」と理由、「話す」ボタン、通話残り時間（`ios/Home/HomeDashboard.swift`、`ios/Home/HomeStage.swift`、`ios/Home/HomeCompanion.swift`）。UI-02、EX-01、VC-02
- 今日の弧（`ios/Home/DayArc.swift`）と、今日・明日の時刻順タイムライン、空き時間への提案（`ios/Home/HomeView.swift` の `DayTimeline`）。UI-01、CX-05
- 今日の3ミッション（朝食・運動・就寝準備）。歩数が目標に届くと自動達成（`ios/Home/MissionTokens.swift`、`wk/missions.ts`）。HL-15、EX-17
- 天気カード（`ios/Home/HomeWeatherCard.swift`、`ios/Device/WeatherService.swift`、`wk/weather.ts`）。CX-13
- 集中中は残り時間カードに切り替わる（`ios/Focus/FocusSessionCard.swift`）。EX-06

### タスクタブ
- 一覧（状態別・期限別）、期限切れの片づけ、ピン留め（`ios/Tasks/TasksView.swift`、`ios/Tasks/TaskBoard.swift`、`ios/Tasks/TaskStatusList.swift`）。UI-05、TM-02
- 手動の登録・編集: 名称、締切、見積、残り、実績、優先度1〜3、状態（`ios/Tasks/TaskEditorView.swift`、`ios/Tasks/TaskEditing.swift`、`wk/user-tasks.ts`）。TC-01、TM-01/06/14
- 貼り付けテキストから候補を作り、確認して保存。同名は重複表示（`ios/TaskImport/TaskImportView.swift`、`ios/TaskImport/TaskImportCandidate.swift`）。TC-15/16
- 生産性カード: 日・過去7日、完了率、見積と実績の差、負荷別の実績（`ios/Tasks/ProductivityCard.swift`、`ios/Records/ProductivityHistory.swift`）。UI-08/10、EX-11
- 集中タイマー（5〜120分）、終了後の進捗確認（`ios/Focus/TaskFocus.swift`、`ios/Focus/FocusStartView.swift`、`wk/focus.ts`）。EX-06/13
- 集中中の SNS・アプリ制限は**このビルドでは動かない**。`FELSMATA_SCREEN_TIME` は `native/ios/project-screentime.yml` にだけあり、`project.yml` にはない（`ios/Focus/FocusProtection.swift:2`）。EX-16、YR-05

### 予定タブ
- 「体調に合わせて予定を相談」の通話入口（`ios/Plan/PlanView.swift:91`）。VC-11
- **「守る時間」カード（PR #46）: ビルドには入っているが実機では出ない**（PR #46 の Worker 未デプロイ、`LIFE_DEFENSE_ENABLED=false`）。中身は容量バー、睡眠・自由時間・余白、体調による控えめ、後ろへ回した重い作業、縮小・延期・辞退の候補（`ios/Plan/LifeDefenseCard.swift`、`ios/Plan/LifeDefense.swift`、`rh/defense.ts`）。PL-07/12/13/24、BT-01/03/05/07、UI-11、YR-07
- 締切までの作業配分: 今日の分、日ごとの配分、「あと◯分入りません」、ほかの課題の保留（`ios/Plan/DeadlineAllocation.swift`、`rh/deadlines.ts`）。PL-01〜04、PL-23
- 今日の体調: 今日終了した主睡眠と本人の目標だけ（`ios/Plan/PlanView.swift:109`）。UI-03
- 今日の予定タイムラインと、計画変更の結果メッセージ。PL-20/22
- 体のサインの感度調整トグル（`ios/Device/StressTuning.swift`）。HL-13

### 設定（歯車から開くシート）
- 通話方式（Agent / 分離音声）、会話のメモリ（確認・訂正・忘れる）、おせっかい通知の多さ、声をかけるタイミング（自動着信の一時停止、Jev、体のサイン、場所ごとの着信学習）（`ios/Settings/SettingsView.swift`、`ios/Settings/UserMemoryView.swift`、`ios/Notifications/CallTimingView.swift`）。JI-20、ME-15
- 起床・就寝・目標、集中（Apple の集中モード用ショートカット案内）、ロック画面の今夜の予定（`ios/Settings/ProfileSetupView.swift`）。ON-05、EX-08
- カレンダー選択（Google、読み取り専用）、ヘルスケア、Oura（`ios/Settings/DataConsentView.swift` の `CalendarSelectionView`）。CX-01、HL-20
- データの利用・同意（保存／外部AI の2段階）、保存した記録の一覧と削除、全データ削除、ログアウト（`ios/Settings/DataConsentView.swift`、`wk/mvp.ts:802`、`wk/mvp.ts:839`）。SC-06/07/16、VC-23

### 通話
- 本人発信と VoIP 着信（CallKit / PushKit）（`ios/Calls/CallCoordinator.swift`、`ios/Calls/CallKitService.swift`、`wk/apns.ts`）。VC-01/02。実機の着信到達は未確認。
- 標準は ElevenLabs Agent（`ios/Calls/ElevenLabsVoiceTransport.swift`）。分離音声（端末内 STT＋Jev 相槌＋OpenAI＋ElevenLabs TTS）は `SPLIT_VOICE_ENABLED` 次第で未確認（`ios/SplitVoice/`、`wk/split-voice/`）。VC-03〜06
- 目的別プリセット9種（`wk/presets.ts`）と、用件を1つ伝える冒頭の一言（`wk/call-opening.ts`）。VC-07/15
- ツール: `record_life_context`、`adjust_day_plan`、`find_life_records`、`delete_life_record`、`cancel_pending_task`、`set_daily_mission`、記憶3種（`ios/Calls/VoiceToolDispatcher.swift`）。VC-10/11/12/19
- 通話結果の再送待ち（`ios/Calls/CallOutbox.swift`）、1日20分の通話枠（`wk/call-budget.ts`）。OP-13、OP-04

### 画面はあるが到達できないもの
- 睡眠画面、ストレス画面、記録画面（睡眠履歴・睡眠段階・HRV・Oura ストレスのカード）。2026-11-16 にタブから外され、呼び出し元は DEBUG のプレビューだけ（`ios/Root/RootView.swift:134`、`ios/Wellbeing/SleepView.swift`、`ios/Wellbeing/StressView.swift`、`ios/Records/RecordsView.swift`）。HL-03/23、UI-07 を「一部」にした理由。

### Watch
- 通話のコンパニオンだけ: 発信、応答、辞退、ミュート、終了、字幕（`native/ios/FELSMATAWatch/WatchCallView.swift`、`native/ios/FELSMATAWatch/WatchCallStore.swift`、`ios/Watch/WatchCallCompanion.swift`）。UI-15
- 録音、タスク登録、進捗更新、HealthKit、コンプリケーション、電池残量の取得はない。TC-03/07、EX-05、YR-03

### 通知・ウィジェット・Live Activity
- ローカルの「おせっかい通知」: 朝、朝食、締切当日、期限切れ、空き時間、予定の区切り、授業後の課題確認、運動、就寝準備。1日 4 / 8 / 14 回まで、20分間隔（`ios/Notifications/NudgePlanner.swift`、`ios/Notifications/NudgeService.swift`、`ios/Notifications/PostClassPrompt.swift`）。JI-01/12、TC-13
- 既定の「どんどん」は予定の途中にも通知を出す（`ios/Notifications/NudgePlanner.swift:175`）。JI-10 を「一部」にした理由。
- サーバー発の通知（時刻の相談、体のサイン、Jev の静かな通知）（`wk/jobs.ts`、`ios/Notifications/VoiceNotificationService.swift`）。実機は未確認。
- ウィジェット「話す」（ホーム小・ロック画面円形）（`native/ios/FELSMATALiveActivity/TalkWidget.swift`）。UI-16、TC-08
- Live Activity 2種: 今夜の予定、集中の残り時間（`native/ios/FELSMATALiveActivity/FelsmataLiveActivity.swift`、`native/ios/FELSMATALiveActivity/FocusActivity.swift`、`wk/live-activity.ts`）。UI-17、EX-07

### バックグラウンド
- HealthKit の背景配信で日次集約を再同期し、サーバーが計画を作り直す（`ios/Device/HealthBackgroundSync.swift`、`wk/index.ts:68`）。PL-18
- 位置の背景更新による場所別の着信可否（`ios/Device/CallPlaceController.swift`）。CX-07
- Durable Object の alarm と Queue: 朝5時の計画、自動着信の候補、Oura のポーリング、通話記録の削除（`wk/scheduler.ts`、`wk/maintenance.ts`、`wk/jobs.ts`、`wk/voice-cleanup.ts`）。Cron は使っていない。

### Worker API（main に既存。稼働は未確認）
- 計画・タスク: `GET /v1/plan/today`、`POST /v1/plan/adjustments`、`POST /v1/tasks`、`GET /v1/mvp`
- 通話: `POST /v1/calls/start|finish|timing|incoming-outcome`、`GET /v1/calls/pending`、`GET|PUT /v1/calls/pause`、`GET|POST /v1/calls/missions`
- 健康・文脈: `POST /v1/health/daily`、`POST /v1/context`、`POST /v1/weather`、`GET|PUT /v1/biometric/settings`、`POST /v1/biometric/signal`
- 連携: `/v1/google/*`、`/v1/oura/*`、`/v1/jev/*`、`/v1/call-place/*`、`/v1/focus`、`/v1/live-activity/device`、`/v1/devices`
- データ: `POST /v1/consent`、`PUT /v1/profile`、`GET|DELETE /v1/records`、`DELETE /v1/account`、`/v1/missions*`、`/v1/memory/migration/*`
- **PR #46 で変わるのは `GET /v1/plan/today` の応答に `lifeDefense` が付く点だけ**（フラグ true のとき）。新しいルートとテーブルはない。

### データ
- Supabase（`sb/20261031130642_felsmata_core.sql` ほか、全表に本人限定の RLS）
  - 主要: `felsmata_profiles`、`felsmata_health_daily`、`felsmata_calls`、`felsmata_tasks`、`felsmata_daily_plans`、`felsmata_records`、`felsmata_devices`、`felsmata_deliveries`
  - 追加分: `felsmata_task_work_logs`、`felsmata_task_plan_baselines`、`felsmata_plan_targets`、`felsmata_plan_operations`、`felsmata_daily_missions`、`felsmata_call_budgets`、`felsmata_memory_migrations`、`felsmata_oura_connections`、`felsmata_oura_daily`
  - 定義はあるが Worker からの書き込みを確認できなかった表: `felsmata_interventions`、`felsmata_character`
- HealthKit の読み取り: 睡眠（段階を含む）、心拍、安静時心拍、HRV（SDNN、RMSSD）、拍動間隔、歩数、運動時間、ワークアウト（`ios/Device/HealthReader.swift:72`）。サーバーへ送るのは日次集約だけ（`ios/Device/DailyHealth.swift`）。
- 端末内: 会話の記憶（GRDB、`ios/Memory/LocalMemoryStore.swift`）、場所別の着信学習（`ios/Device/CallPlaceLearning.swift`）、感度調整（`ios/Device/StressTuning.swift`）、通話の再送待ち、授業後の下書き。

## 2. 未実装・一部

### 2.1 P0 未実装（全件、ID・見出し）
10件。
- TM-03 プロジェクト
- TM-04 サブタスク分解
- TM-10 締切変更可否
- TM-11 分割可否
- CX-02 Apple Calendar
- PL-21 カレンダー反映
- SC-19 バックアップ復旧
- OP-01 クラッシュ監視
- OP-18 不具合フィードバック
- YR-11 異常傾向継続時の医療相談勧奨

### 2.2 P0 一部（全件、ID・見出し・不足）
45件。

| ID | 見出し | 不足 |
|---|---|---|
| ON-01 | Apple・Google認証 | Google のみ。Apple ログインなし |
| TC-14 | カレンダー・リマインダー同期 | Google カレンダーの予定読み取りだけ。タスク化とリマインダー同期なし |
| TC-15 | 重複検出統合 | 貼り付け時の同名表示と通話指示だけ。統合なし |
| TC-16 | 抽出結果確認修正 | 貼り付けは確認画面あり。通話抽出は保存前の確認画面なし |
| TM-01 | 名称・詳細・締切・優先度 | 「詳細」の項目がない |
| TM-18 | 重要度・緊急度 | 優先度1〜3の1軸だけ |
| CX-17 | 個人予定余暇保護 | 個人予定は塞ぐ。自由時間の下限は PR #46 フラグ裏 |
| HL-03 | 睡眠時間段階 | 段階は端末で読むが、表示画面に到達できない。同期は合計分だけ |
| HL-04 | 睡眠規則性 | 本人回答からの社会的時差だけ。実測からの規則性指標なし、画面は到達不可 |
| HL-11 | 主観疲労 | 本人が数値で言ったときだけ保存。入力UIなし、定例では尋ねない |
| HL-18 | 欠測異常検知 | 欠測・鮮度は扱う。異常検知なし |
| PL-07 | 体調考慮 | 既存は寝不足で昼寝・短い散歩。作業量への反映は PR #46 フラグ裏 |
| PL-12 | 余暇・やりたいこと | 自由時間の下限はフラグ裏。「やりたいこと」の枠なし |
| PL-13 | バッファ | 余白10%はフラグ裏 |
| PL-24 | キャパオーバー検出 | タスクごとの不足分は既存。全体の3段階判定はフラグ裏 |
| JI-02 | 未着手遅延検知 | 期限切れの通知だけ。予定枠を過ぎた未着手の検知なし |
| JI-10 | 会議授業睡眠中抑制 | 着信とサーバー通知は抑制。ローカル通知は既定設定で予定の途中にも出る |
| JI-19 | 判断理由記録 | 配信の状態（sent / suppressed / failed）だけ。理由は残らない |
| VC-13 | 主観体調聴取 | 聴くが、保存は本人が数値で答えた場合だけ |
| VC-20 | 要約実行事項保存 | 構造化記録だけ。通話要約と決めた行動の保存なし |
| VC-21 | 失敗時通知チャット | 時刻相談の通知と不在の受け止めだけ。チャットなし |
| EX-02 | 次の具体アクション | 画面は「◯◯をN分」まで。最初の一歩は通話の指示だけ |
| EX-04 | 作業時間測定 | タイマーは実績に入れない。実績は本人申告 |
| EX-13 | 完了報告振り返り | 集中後の進捗確認はある。日次の振り返りは廃止済みの保存領域だけ |
| EX-15 | 健康を犠牲にした作業抑制 | 睡眠窓は既存。余暇・体調による抑制はフラグ裏 |
| BT-01 | 総工数可処分時間比較 | 締切ごとの比はフラグ裏。既存はタスクごとの不足分 |
| UI-03 | コンディション | 主睡眠だけ。体調による控えめの表示はフラグ裏 |
| UI-04 | 週間カレンダー | 今日・明日の切替と、締切ごとの日別配分だけ |
| SC-02 | 通信保存暗号化 | 端末ファイルの保護はある。通信とDB側の暗号化はコードで確認できず |
| SC-03 | Keychain | アプリのコードに Keychain の利用なし。SDK 既定の保存先は未確認 |
| SC-04 | 生体とタスク分離 | 表は分かれている。計画用AIには両方を一緒に送る |
| SC-07 | 削除エクスポート | 削除だけ。エクスポートなし |
| SC-10 | OAuthトークン | サーバー側で保持・更新・失効。保存時の暗号化は未確認 |
| SC-12 | AI操作監査 | 操作の冪等記録と記録の出所だけ。監査ログ・閲覧なし |
| SC-14 | 高リスク承認 | 削除は口頭の了承。外部送信の機能自体がなく承認の仕組みなし |
| SC-15 | 機微情報端末内処理 | 記憶・体のサイン・場所は端末内。標準通話の音声は外部処理、記録はサーバー保存 |
| SC-16 | 退会消去 | FELSMATA のデータは全削除。共通の認証アカウントは残す設計 |
| OP-02 | API障害監視 | `/health` とエラーログだけ。監視・通知なし |
| OP-03 | 音声品質監視 | 端末内の診断だけ。集約・監視なし |
| OP-04 | AIコスト | 通話20分と Jev の回数上限だけ。費用の計測なし |
| OP-11 | N=1検証 | 最初の1週間との比較表示だけ。検証の枠組みなし |
| YR-01 | 端末内原則・同期最小化 | 記憶は端末内。タスク・工数・記録はサーバー保存 |
| YR-02 | 生体欠損日の通話補完 | 欠測でも計画は続く。通話は欠測時に睡眠を尋ねない方針 |
| YR-04 | MVA | 通話指示の「最初の一歩」だけ。MVA のデータ・画面なし |
| YR-07 | ブッチング予兆→承認→送信 | 予兆と候補の提示まで（フラグ裏）。承認・出欠変更・送信なし |

### 2.3 P1 未実装／一部（カテゴリ単位）
未実装 66件、一部 49件。

| カテゴリ | 未実装 | 一部 |
|---|---|---|
| ON | 1: ON-06 | 3: ON-08, 11, 12 |
| TC | 8: TC-03, 07, 09, 10, 11, 12, 19, 20 | 5: TC-04, 05, 08, 18, 21 |
| TM | 8: TM-05, 08, 09, 12, 13, 15, 16, 17 | 1: TM-07 |
| CX | 1: CX-08 | 4: CX-07, 09, 14, 18 |
| HL | 1: HL-16 | 4: HL-12, 19, 20, 23 |
| PL | 6: PL-05, 08, 09, 14, 15, 26 | 3: PL-06, 18, 25 |
| JI | 1: JI-14 | 2: JI-04, 09 |
| VC | 0 | 4: VC-14, 22, 24, 25 |
| EX | 3: EX-05, 09, 12 | 2: EX-08, 10 |
| AG | 16: AG-01〜10, 12〜17 | 0 |
| BT | 7: BT-02, 06, 08, 09, 10, 13, 14 | 5: BT-03, 04, 05, 07, 11 |
| ME | 2: ME-05, 07 | 5: ME-04, 08, 11, 14, 16 |
| UI | 3: UI-09, 12, 14 | 6: UI-06, 07, 11, 13, 15, 16 |
| SC | 2: SC-09, 18 | 0 |
| OP | 4: OP-07, 08, 16, 17 | 1: OP-14 |
| YR | 3: YR-08, 09, 15 | 4: YR-03, 05, 12, 14 |

### 2.4 P2 未実装／一部（カテゴリ単位）
未実装 21件、一部 3件。

| カテゴリ | 未実装 | 一部 |
|---|---|---|
| TC | 1: TC-06 | 0 |
| CX | 2: CX-15, 16 | 1: CX-12 |
| HL | 2: HL-14, 17 | 0 |
| JI | 4: JI-15, 16, 17, 18 | 0 |
| EX | 0 | 2: EX-16, 17 |
| AG | 3: AG-11, 18, 19 | 0 |
| BT | 1: BT-12 | 0 |
| ME | 3: ME-06, 09, 18 | 0 |
| OP | 2: OP-10, 12 | 0 |
| YR | 3: YR-06, 10, 13 | 0 |

## 3. 集計

SC-15 は YR-01 の指定どおり P0 として数えた（P0 130 / P1 145 / P2 26）。各セルは 実装済み／一部／未実装。

| カテゴリ | P0 | P1 | P2 | 計（済／一部／未） | 合計 |
|---|---|---|---|---|---|
| ON | 7／1／0 | 1／3／1 | – | 8／4／1 | 13 |
| TC | 3／3／0 | 1／5／8 | 0／0／1 | 4／8／9 | 21 |
| TM | 3／2／4 | 0／1／8 | – | 3／3／12 | 18 |
| CX | 4／1／1 | 3／4／1 | 1／1／2 | 8／6／4 | 18 |
| HL | 5／4／0 | 6／4／1 | 1／0／2 | 12／8／3 | 23 |
| PL | 9／4／1 | 3／3／6 | – | 12／7／7 | 26 |
| JI | 7／3／0 | 3／2／1 | 0／0／4 | 10／5／5 | 20 |
| VC | 16／3／0 | 2／4／0 | – | 18／7／0 | 25 |
| EX | 3／4／0 | 3／2／3 | 0／2／0 | 6／8／3 | 17 |
| AG | – | 0／0／16 | 0／0／3 | 0／0／19 | 19 |
| BT | 0／1／0 | 0／5／7 | 0／0／1 | 0／6／8 | 14 |
| ME | 4／0／0 | 4／5／2 | 0／0／3 | 8／5／5 | 18 |
| UI | 3／2／0 | 3／6／3 | – | 6／8／3 | 17 |
| SC | 7／9／1 | 0／0／2 | – | 7／9／3 | 19 |
| OP | 4／4／2 | 1／1／4 | 0／0／2 | 5／5／8 | 18 |
| YR | 0／4／1 | 0／4／3 | 0／0／3 | 0／8／7 | 15 |
| **総計** | **75／45／10（130）** | **30／49／66（145）** | **2／3／21（26）** | **107／97／97** | **301** |

## 4. 全項目表

「実機」列の読み方は次のとおり。

- **動く**: 端末内で完結、または main に既存の Worker API で動く設計（main Worker の稼働は未確認の前提）。
- **動かない（PR#46）**: PR #46 の Worker 未デプロイ、かつ `LIFE_DEFENSE_ENABLED=false` のため。
- **未確認**: 外部連携の設定（APNs / VoIP、Jev、Oura、分離音声フラグなど）次第。
- 「既存分は動く」は、一部のうち main に既にある部分だけが動くという意味。

| ID | 見出し | 優先度 | 判定 | 実機 | 根拠ファイル | 不足・備考 |
|---|---|---|---|---|---|---|
| ON-01 | Apple・Google認証 | P0 | 一部 | 動く（Google） | ios/Auth/AuthService.swift | Apple ログインなし |
| ON-02 | HealthKit権限 | P0 | 実装済み | 動く | ios/Device/HealthReader.swift | |
| ON-03 | カレンダー連携 | P0 | 実装済み | 動く | wk/google.ts, ios/Settings/DataConsentView.swift | Google のみ、読み取り専用 |
| ON-04 | 通知・マイク・位置権限 | P0 | 実装済み | 動く | ios/Onboarding/OnboardingView.swift, ios/Device/LocationProvider.swift | マイクは通話時に要求 |
| ON-05 | 起床就寝時刻 | P0 | 実装済み | 動く | ios/Settings/ProfileSetupView.swift, wk/conversation.ts | |
| ON-06 | 生活拠点 | P1 | 未実装 | - | ios/Device/CallPlaceController.swift | 自宅・研究室などの登録なし。場所別の着信可否だけ |
| ON-07 | 悩みヒアリング | P0 | 実装済み | 動く | ios/Onboarding/OnboardingAnswers.swift, wk/presets.ts | |
| ON-08 | やりたいこと・長期目標 | P1 | 一部 | 動く | ios/Onboarding/OnboardingAnswers.swift, ios/Memory/LocalMemoryModels.swift | 「整えたいこと」と歩数目標、記憶の goal だけ |
| ON-09 | 通話可能時間 | P0 | 実装済み | 動く | ios/Onboarding/OnboardingAnswers.swift, wk/life-constraints.ts | 大まかな帯→通話で時刻を確定 |
| ON-10 | 介入頻度・積極性 | P1 | 実装済み | 動く | ios/Notifications/NudgePlanner.swift | 控えめ／ふつう／どんどん |
| ON-11 | 声・話し方・キャラクター設定 | P1 | 一部 | 動く | ios/Settings/SettingsView.swift | 通話方式と呼び名だけ。声・話し方は選べない |
| ON-12 | 初期ベースライン | P1 | 一部 | 動く | wk/health-context.ts, sb/20261101030157_felsmata_productivity_baselines.sql | 14日の睡眠中央値と最初の1週間の生産性だけ |
| ON-13 | 生体・文脈利用範囲 | P0 | 実装済み | 動く | ios/Settings/DataConsentView.swift, ios/Settings/SettingsView.swift | 保存／外部AI／Jev／体のサイン／場所／Oura を別々に同意 |
| TC-01 | 手動登録 | P0 | 実装済み | 動く | ios/Tasks/TaskEditorView.swift, wk/user-tasks.ts | |
| TC-02 | 通話から抽出 | P0 | 実装済み | 動く | wk/conversation.ts, ios/Calls/VoiceToolDispatcher.swift | 1通話16件まで |
| TC-03 | Watch短時間録音 | P1 | 未実装 | - | native/ios/FELSMATAWatch/WatchCallStore.swift | Watch は通話操作だけ |
| TC-04 | 自動文字起こし | P1 | 一部 | 未確認 | ios/SplitVoice/SplitSpeechTurn.swift | 通話中の認識だけ。録音の文字起こしなし |
| TC-05 | タスク・締切抽出 | P1 | 一部 | 動く | wk/conversation.ts, ios/TaskImport/TaskImportCandidate.swift | 通話内の抽出と、貼り付けの行分割だけ |
| TC-06 | 指ジェスチャー録音起動 | P2 | 未実装 | - | - | |
| TC-07 | ウォッチフェイス起動 | P1 | 未実装 | - | native/ios/project.yml | Watch 用ウィジェット拡張なし |
| TC-08 | iPhoneウィジェット | P1 | 一部 | 動く | native/ios/FELSMATALiveActivity/TalkWidget.swift | 通話を始めるだけ。タスク入力なし |
| TC-09 | Siri・ショートカット | P1 | 未実装 | - | native/ios/FELSMATAShared/StartWidgetCall.swift | インテントは `isDiscoverable = false` |
| TC-10 | 共有シート | P1 | 未実装 | - | - | 共有拡張なし |
| TC-11 | メールから候補抽出 | P1 | 未実装 | - | - | |
| TC-12 | PDF・画像・スクリーンショット抽出 | P1 | 未実装 | - | ios/TaskImport/TaskImportView.swift | 貼り付けテキストだけ |
| TC-13 | 授業会議後入力促進 | P1 | 実装済み | 動く | ios/Notifications/PostClassPrompt.swift, ios/Notifications/NudgePlanner.swift | 授業のみ、ローカル通知 |
| TC-14 | カレンダー・リマインダー同期 | P0 | 一部 | 動く | wk/google.ts | 予定の読み取りだけ |
| TC-15 | 重複検出統合 | P0 | 一部 | 動く | ios/TaskImport/TaskImportCandidate.swift, wk/conversation.ts | 統合なし |
| TC-16 | 抽出結果確認修正 | P0 | 一部 | 動く | ios/TaskImport/TaskImportView.swift, ios/Tasks/TaskEditorView.swift | 通話抽出は事後編集 |
| TC-17 | 曖昧な締切等の質問 | P0 | 実装済み | 動く | wk/conversation.ts | 通話プロンプトの指示 |
| TC-18 | 抜け漏れ確認 | P1 | 一部 | 動く | wk/presets.ts | 「予定表にない用事は？」の質問だけ |
| TC-19 | 繰返し認識 | P1 | 未実装 | - | - | |
| TC-20 | 自他タスク識別 | P1 | 未実装 | - | - | |
| TC-21 | 発生源・資料保存 | P1 | 一部 | 動く | sb/20261031130642_felsmata_core.sql | source（call / user）だけ。資料なし |
| TM-01 | 名称・詳細・締切・優先度 | P0 | 一部 | 動く | ios/Tasks/TaskEditing.swift, wk/user-tasks.ts | 「詳細」なし |
| TM-02 | 状態管理 | P0 | 実装済み | 動く | wk/user-tasks.ts, ios/App/MVPState.swift | 未着手／進行中／完了／延期／やめた |
| TM-03 | プロジェクト | P0 | 未実装 | - | - | |
| TM-04 | サブタスク分解 | P0 | 未実装 | - | - | 設計書は #44 の範囲と記載 |
| TM-05 | 依存関係 | P1 | 未実装 | - | - | 同上 |
| TM-06 | 工数推定 | P0 | 実装済み | 動く | rh/slots.ts, sb/20261101041223_felsmata_task_productivity_framework.sql | 本人見積と仮の25分。AI の推定はしない |
| TM-07 | 認知負荷推定 | P1 | 一部 | 動く | wk/conversation.ts | 本人が答えた負荷1〜5だけ。推定なし |
| TM-08 | 身体負荷分類 | P1 | 未実装 | - | - | |
| TM-09 | 場所・必要機材 | P1 | 未実装 | - | - | |
| TM-10 | 締切変更可否 | P0 | 未実装 | - | - | |
| TM-11 | 分割可否 | P0 | 未実装 | - | rh/deadlines.ts | 常に分割して配る |
| TM-12 | 他者依存 | P1 | 未実装 | - | - | |
| TM-13 | 関連資料・URL・ファイル | P1 | 未実装 | - | - | |
| TM-14 | 実作業時間 | P0 | 実装済み | 動く | sb/20261101041223_felsmata_task_productivity_framework.sql, wk/task-context.ts | 累計と日別の作業記録 |
| TM-15 | 工数の個人補正 | P1 | 未実装 | - | ios/Tasks/ProductivityCard.swift | 差の表示だけ |
| TM-16 | 長期目標との紐付け | P1 | 未実装 | - | - | |
| TM-17 | 委任・AI実行可能性 | P1 | 未実装 | - | - | |
| TM-18 | 重要度・緊急度 | P0 | 一部 | 動く | wk/user-tasks.ts | 優先度1軸 |
| CX-01 | Google Calendar | P0 | 実装済み | 動く | wk/google.ts, wk/scheduler.ts | |
| CX-02 | Apple Calendar | P0 | 未実装 | - | - | EventKit の利用なし |
| CX-03 | 授業会議勤務時間 | P0 | 実装済み | 動く | wk/day.ts, sb/20261031130642_felsmata_core.sql | 予定の分類と拘束 |
| CX-04 | カレンダー外の個人予定 | P0 | 実装済み | 動く | wk/life-constraints.ts | 通話で登録 |
| CX-05 | 空き時間 | P0 | 実装済み | 動く | rh/slots.ts, wk/deadline-forecast.ts | |
| CX-06 | 現在地 | P1 | 実装済み | 動く | ios/Device/LocationProvider.swift, ios/Device/CallPlaceController.swift | |
| CX-07 | 滞在場所推定 | P1 | 一部 | 動く | ios/Device/CallPlaceLearning.swift | 約250m区画の照合だけ |
| CX-08 | 移動時間・手段 | P1 | 未実装 | - | - | |
| CX-09 | 時間帯別行動傾向 | P1 | 一部 | 動く | ios/Device/CallPlaceLearning.swift | 着信の応答傾向だけ |
| CX-10 | 通話可能状況 | P1 | 実装済み | 動く | wk/interruption-policy.ts, wk/jobs.ts | |
| CX-11 | 睡眠食事入浴習慣 | P1 | 実装済み | 動く | rh/day.ts, rh/sleep.ts | |
| CX-12 | カフェイン記録 | P2 | 一部 | 動く | rh/sleep.ts | 締切時刻の算出だけ。摂取の記録なし |
| CX-13 | 天候・外気温 | P2 | 実装済み | 動く | ios/Device/WeatherService.swift, wk/weather.ts | |
| CX-14 | 集中モード状態 | P1 | 一部 | 動く | wk/focus.ts, ios/Focus/FocusSessionCard.swift | アプリ内の集中だけ。OS の状態は読めない |
| CX-15 | デバイス利用文脈 | P2 | 未実装 | - | - | |
| CX-16 | 将来文脈予測 | P2 | 未実装 | - | - | |
| CX-17 | 個人予定余暇保護 | P0 | 一部 | 既存分は動く／下限は動かない（PR#46） | rh/day.ts, rh/protection.ts | |
| CX-18 | 時差休日不規則予定 | P1 | 一部 | 動く | wk/interruption-policy.ts, wk/sleep-rhythm.ts | 休日の判定なし |
| HL-01 | HealthKit睡眠 | P0 | 実装済み | 動く | ios/Device/HealthReader.swift | |
| HL-02 | 睡眠開始終了 | P0 | 実装済み | 動く | ios/Device/DailyHealth.swift, wk/health.ts | |
| HL-03 | 睡眠時間段階 | P0 | 一部 | 動く（時間のみ） | ios/Device/SleepEpisodes.swift, ios/Records/SleepPhaseChart.swift | 段階の表示に到達不可 |
| HL-04 | 睡眠規則性 | P0 | 一部 | 動く（聴取のみ） | wk/sleep-rhythm.ts, ios/Wellbeing/SleepRhythm.swift | 実測の指標なし |
| HL-05 | 平常時比較 | P0 | 実装済み | 動く | wk/health-context.ts, ios/Device/StressSignal.swift | 計画への反映は PR#46 |
| HL-06 | HRV取得 | P0 | 実装済み | 動く | ios/Device/HealthReader.swift, ios/Device/LocalHRV.swift | |
| HL-07 | 安静時心拍 | P1 | 実装済み | 動く | ios/Device/HealthReader.swift, wk/health.ts | 計画への反映は PR#46 |
| HL-08 | 心拍時系列 | P1 | 実装済み | 動く | ios/Device/HealthReader.swift, ios/Device/StressSignal.swift | 端末内で使用 |
| HL-09 | HRV個人基準 | P0 | 実装済み | 動く | ios/Device/StressSignal.swift | 着信判断用。計画用は rh/condition.ts（PR#46） |
| HL-10 | ストレス傾向 | P1 | 実装済み | 未確認 | ios/Device/StressSignal.swift, wk/biometric.ts | 表示画面は到達不可 |
| HL-11 | 主観疲労 | P0 | 一部 | 動く | wk/conversation.ts | |
| HL-12 | 主観ストレス | P1 | 一部 | 動く | wk/conversation.ts, ios/Calls/VoiceToolDispatcher.swift | 入力UIなし |
| HL-13 | 主観による補正 | P1 | 実装済み | 動く | ios/Device/StressTuning.swift | 計画用は rh/condition.ts（PR#46） |
| HL-14 | 生理周期等任意情報 | P2 | 未実装 | - | - | |
| HL-15 | 歩数活動量 | P2 | 実装済み | 動く | ios/Device/DailyHealth.swift, wk/health-context.ts | |
| HL-16 | 時間帯別コンディション | P1 | 未実装 | - | wk/presets.ts | 初回の質問1つだけ |
| HL-17 | 将来疲労回復予測 | P2 | 未実装 | - | - | |
| HL-18 | 欠測異常検知 | P0 | 一部 | 動く | rh/freshness.ts, wk/health-context.ts | 異常検知なし |
| HL-19 | 確信度 | P1 | 一部 | 動く | ios/Device/StressSignal.swift, sb/20261031130642_felsmata_core.sql | 鮮度と境界付近の扱いだけ |
| HL-20 | Oura・Garmin等 | P1 | 一部 | 未確認 | wk/oura.ts, ios/Auth/OuraAuthorization.swift | Garmin なし。Oura 直結は承認フラグ次第 |
| HL-21 | 重複排除 | P1 | 実装済み | 動く | ios/Device/StressSignal.swift, wk/health.ts | |
| HL-22 | 測定方式差 | P1 | 実装済み | 動く | ios/Device/LocalHRV.swift | SDNN と RMSSD を分離 |
| HL-23 | 体調変化履歴 | P1 | 一部 | 動く（保存のみ） | ios/Records/SleepHistoryCard.swift, wk/health-context.ts | 履歴画面に到達不可 |
| PL-01 | 締切逆算 | P0 | 実装済み | 動く | rh/deadlines.ts | |
| PL-02 | 固定予定回避 | P0 | 実装済み | 動く | rh/slots.ts, rh/day.ts | |
| PL-03 | 工数に応じた枠 | P0 | 実装済み | 動く | rh/deadlines.ts, rh/slots.ts | 1枠50分まで |
| PL-04 | 複数日分散 | P0 | 実装済み | 動く | rh/deadlines.ts, wk/deadline-forecast.ts | 最長7日 |
| PL-05 | 依存関係 | P1 | 未実装 | - | - | |
| PL-06 | 認知負荷対応 | P1 | 一部 | 動かない（PR#46） | rh/protection.ts | 重い作業の当日回避だけ |
| PL-07 | 体調考慮 | P0 | 一部 | 既存分は動く／係数は動かない（PR#46） | rh/condition.ts, rh/slots.ts | |
| PL-08 | 移動時間 | P1 | 未実装 | - | - | |
| PL-09 | 場所機材 | P1 | 未実装 | - | - | |
| PL-10 | 睡眠時間確保 | P0 | 実装済み | 動く | rh/sleep.ts, rh/adjustments.ts | 7時間未満にしない |
| PL-11 | 食事休息 | P0 | 実装済み | 動く | rh/slots.ts, rh/day.ts | |
| PL-12 | 余暇・やりたいこと | P0 | 一部 | 動かない（PR#46） | rh/protection.ts | |
| PL-13 | バッファ | P0 | 一部 | 動かない（PR#46） | rh/protection.ts, wk/life-defense.ts | |
| PL-14 | 高負荷連続回避 | P1 | 未実装 | - | - | |
| PL-15 | 切替コスト | P1 | 未実装 | - | - | |
| PL-16 | 緊急タスク再配置 | P0 | 実装済み | 動く | wk/user-tasks.ts, wk/jobs.ts | 保存のたびに全体を再計算 |
| PL-17 | 遅延再配置 | P0 | 実装済み | 動く | rh/deadlines.ts, wk/jobs.ts | 残量で配り直す |
| PL-18 | 体調変化再配置 | P1 | 一部 | 既存分は動く／作業量は動かない（PR#46） | wk/index.ts, rh/protection.ts | 健康同期で再計算はする |
| PL-19 | 本人修正固定 | P0 | 実装済み | 動く | rh/adjustments.ts, wk/plan-adjustments.ts | |
| PL-20 | 配置理由 | P1 | 実装済み | 動く | rh/deadlines.ts, rh/slots.ts | |
| PL-21 | カレンダー反映 | P0 | 未実装 | - | wk/google.ts | 権限は calendar.readonly |
| PL-22 | 計画変更履歴 | P1 | 実装済み | 動く | sb/20261101041235_felsmata_plan_adjustments.sql, ios/Settings/PlanRecordPresentation.swift | |
| PL-23 | 締切超過予測 | P1 | 実装済み | 動く | rh/deadlines.ts, ios/Plan/DeadlineAllocation.swift | |
| PL-24 | キャパオーバー検出 | P0 | 一部 | 既存分は動く／判定は動かない（PR#46） | rh/overload.ts, rh/deadlines.ts | |
| PL-25 | 締切変更委任提案 | P1 | 一部 | 既存分は動く／候補は動かない（PR#46） | ios/Tasks/TaskEditing.swift, rh/butching.ts | 委任なし |
| PL-26 | 過度な再配置抑制 | P1 | 未実装 | - | - | |
| JI-01 | 開始予定時刻検知 | P0 | 実装済み | 動く | ios/Notifications/NudgePlanner.swift, wk/call-purpose.ts | |
| JI-02 | 未着手遅延検知 | P0 | 一部 | 動く | ios/Notifications/NudgePlanner.swift | |
| JI-03 | ストレス介入候補 | P1 | 実装済み | 未確認 | wk/biometric.ts, wk/jobs.ts | |
| JI-04 | 体調変化介入候補 | P1 | 一部 | 未確認 | wk/scheduler.ts, wk/call-opening.ts | 心拍・HRV と Oura の日次変化だけ |
| JI-05 | 必要性判定 | P0 | 実装済み | 動く | wk/jobs.ts, wk/call-purpose.ts | 用件がなければ見送る |
| JI-06 | 実行可能性 | P0 | 実装済み | 動く | wk/interruption-policy.ts | |
| JI-07 | 介入受容性 | P0 | 実装済み | 動く | wk/jobs.ts, wk/call-place.ts | |
| JI-08 | 通話通知ハプティクス選択 | P1 | 実装済み | 未確認 | wk/jev.ts, wk/jobs.ts | 電話／通知／見送り。ハプティクスなし |
| JI-09 | 内容強度調整 | P1 | 一部 | 動く | ios/Notifications/NudgePlanner.swift | 通知の多さだけ |
| JI-10 | 会議授業睡眠中抑制 | P0 | 一部 | 動く | wk/interruption-policy.ts, ios/Notifications/NudgePlanner.swift | |
| JI-11 | クールダウン | P0 | 実装済み | 動く | wk/scheduler.ts, wk/planning.ts | 自動着信60分、通知20分 |
| JI-12 | 過剰通知防止 | P0 | 実装済み | 動く | ios/Notifications/NudgePlanner.swift, wk/call-budget.ts | |
| JI-13 | 応答拒否無応答学習 | P1 | 実装済み | 動く | ios/Device/CallPlaceLearning.swift, wk/call-followup.ts | 場所×時間帯 |
| JI-14 | 効果的介入学習 | P1 | 未実装 | - | - | |
| JI-15 | 介入疲労推定 | P2 | 未実装 | - | - | |
| JI-16 | 介入ありなし比較 | P2 | 未実装 | - | - | |
| JI-17 | SNS先延ばし介入 | P2 | 未実装 | - | - | |
| JI-18 | 動機付け最適化 | P2 | 未実装 | - | - | |
| JI-19 | 判断理由記録 | P0 | 一部 | 動く | wk/jobs.ts | |
| JI-20 | 介入停止休止 | P0 | 実装済み | 動く | wk/call-timing.ts, ios/Settings/SettingsView.swift | |
| VC-01 | 能動的通話提案着信UX | P0 | 実装済み | 未確認 | ios/Calls/CallKitService.swift, wk/apns.ts | VoIP の到達は未確認 |
| VC-02 | ユーザー開始 | P0 | 実装済み | 動く | ios/Calls/CallCoordinator.swift, wk/mvp.ts | |
| VC-03 | リアルタイムSTT | P0 | 実装済み | 動く | ios/Calls/ElevenLabsVoiceTransport.swift | |
| VC-04 | 音声生成 | P0 | 実装済み | 動く | ios/Calls/ElevenLabsVoiceTransport.swift, wk/split-voice/tts.ts | |
| VC-05 | ターンテイキング | P0 | 実装済み | 動く | ios/Calls/ElevenLabsVoiceTransport.swift, wk/split-voice/turn-core.ts | |
| VC-06 | 割込み | P0 | 実装済み | 動く | ios/SplitVoice/VoiceTransportRouter.swift | |
| VC-07 | 目的別対話制御 | P0 | 実装済み | 動く | wk/presets.ts | Capacity Alert と Daily Review はない |
| VC-08 | 過去会話記憶 | P1 | 実装済み | 動く | ios/Memory/LocalMemoryStore.swift, ios/Memory/LocalMemorySession.swift | |
| VC-09 | 現在予定生体参照 | P0 | 実装済み | 動く | wk/health-context.ts, wk/call-opening.ts | |
| VC-10 | タスク登録 | P0 | 実装済み | 動く | wk/conversation.ts | |
| VC-11 | 再配置 | P0 | 実装済み | 動く | ios/Calls/PlanAdjustment.swift, wk/plan-adjustments.ts | 移動・取消・元に戻す |
| VC-12 | 進捗確認 | P0 | 実装済み | 動く | wk/presets.ts, wk/conversation.ts | |
| VC-13 | 主観体調聴取 | P0 | 一部 | 動く | wk/presets.ts, wk/conversation.ts | |
| VC-14 | 不応答理由学習 | P1 | 一部 | 動く | wk/call-followup.ts, ios/Calls/IncomingCallOutcome.swift | 結果は記録。理由は尋ねない |
| VC-15 | 開始会話多様化 | P1 | 実装済み | 動く | wk/call-opening.ts | |
| VC-16 | 共感と具体提案 | P0 | 実装済み | 動く | wk/presets.ts | |
| VC-17 | 着手後押し | P0 | 実装済み | 動く | wk/presets.ts, ios/Home/HomeStage.swift | |
| VC-18 | リカバリー | P0 | 実装済み | 動く | wk/call-purpose.ts, wk/presets.ts | |
| VC-19 | ツール呼出 | P0 | 実装済み | 動く | ios/Calls/VoiceToolDispatcher.swift | |
| VC-20 | 要約実行事項保存 | P0 | 一部 | 動く | wk/conversation.ts | |
| VC-21 | 失敗時通知チャット | P0 | 一部 | 未確認 | wk/apns.ts, wk/call-followup.ts | |
| VC-22 | モデルフォールバック | P1 | 一部 | 動く | wk/planning.ts, ios/SplitVoice/VoiceTransportRouter.swift | 計画はルールへ戻る。通話は切り替えない |
| VC-23 | 内容確認削除 | P0 | 実装済み | 動く | ios/Settings/SettingsView.swift, wk/record-history.ts | |
| VC-24 | 品質遅延測定 | P1 | 一部 | 未確認 | ios/Calls/VoiceResponseWatchdog.swift, wk/split-voice/call-diagnostics.ts | 分離音声中心 |
| VC-25 | 対話スタイル適応 | P1 | 一部 | 動く | wk/presets.ts | 呼び名と困りごとの反映だけ |
| EX-01 | 今やるタスク | P0 | 実装済み | 動く | ios/Home/HomeDashboard.swift, ios/Home/HomeCompanion.swift | |
| EX-02 | 次の具体アクション | P0 | 一部 | 動く | wk/presets.ts, ios/Home/HomeStage.swift | |
| EX-03 | 開始完了 | P0 | 実装済み | 動く | ios/Tasks/TaskEditing.swift | |
| EX-04 | 作業時間測定 | P0 | 一部 | 動く | ios/Focus/TaskFocus.swift, wk/conversation.ts | |
| EX-05 | Watch進捗更新 | P1 | 未実装 | - | - | |
| EX-06 | 集中タイマー | P1 | 実装済み | 動く | ios/Focus/TaskFocus.swift, wk/focus.ts | |
| EX-07 | Live Activities | P1 | 実装済み | 動く | native/ios/FELSMATALiveActivity/FocusActivity.swift | |
| EX-08 | 集中モード | P1 | 一部 | 動く | ios/Focus/FocusSessionCard.swift, ios/Focus/TaskFocus.swift | ショートカットの手動設定が要る |
| EX-09 | 資料アクセス | P1 | 未実装 | - | - | |
| EX-10 | 中断再開 | P1 | 一部 | 動く | ios/Focus/TaskFocus.swift, ios/Tasks/TaskEditing.swift | 途中終了と保留からの再開だけ |
| EX-11 | 計画実工数比較 | P0 | 実装済み | 動く | ios/Tasks/ProductivityCard.swift | |
| EX-12 | 遅延時再分解 | P1 | 未実装 | - | - | |
| EX-13 | 完了報告振り返り | P0 | 一部 | 動く | ios/Focus/TaskFocus.swift, wk/daily-reflection.ts | |
| EX-14 | 休息提案 | P1 | 実装済み | 動く | rh/slots.ts, ios/Notifications/NudgePlanner.swift | 昼寝・散歩・ひと息 |
| EX-15 | 健康を犠牲にした作業抑制 | P0 | 一部 | 既存分は動く／余暇・体調は動かない（PR#46） | rh/sleep.ts, rh/protection.ts | |
| EX-16 | SNS利用制限 | P2 | 一部 | 動かない（ビルドフラグなし） | ios/Focus/FocusProtection.swift, native/ios/project-screentime.yml | |
| EX-17 | 報酬達成演出 | P2 | 一部 | 動く | ios/Home/MissionTokens.swift | 達成の表情と吹き出しだけ。なかよし度の表示なし |
| AG-01 | MCPサーバー | P1 | 未実装 | - | - | 該当コードなし |
| AG-02 | タスク情報公開 | P1 | 未実装 | - | - | |
| AG-03 | 実行予定公開 | P1 | 未実装 | - | - | |
| AG-04 | 最小文脈公開 | P1 | 未実装 | - | - | |
| AG-05 | 関連資料公開 | P1 | 未実装 | - | - | |
| AG-06 | 事前準備依頼 | P1 | 未実装 | - | - | |
| AG-07 | 資料収集調査 | P1 | 未実装 | - | - | |
| AG-08 | 草案作成 | P1 | 未実装 | - | - | |
| AG-09 | 手順要点整理 | P1 | 未実装 | - | - | |
| AG-10 | 対応機能管理 | P1 | 未実装 | - | - | |
| AG-11 | エージェント選択 | P2 | 未実装 | - | - | |
| AG-12 | 結果受信 | P1 | 未実装 | - | - | |
| AG-13 | タスク紐付け | P1 | 未実装 | - | - | |
| AG-14 | 進捗失敗再試行 | P1 | 未実装 | - | - | |
| AG-15 | 操作権限 | P1 | 未実装 | - | - | |
| AG-16 | 承認制御 | P1 | 未実装 | - | - | |
| AG-17 | 外部AIタスク追加提案 | P1 | 未実装 | - | - | |
| AG-18 | Mac mini連携 | P2 | 未実装 | - | - | |
| AG-19 | 作業分担オーケストレーション | P2 | 未実装 | - | - | |
| BT-01 | 総工数可処分時間比較 | P0 | 一部 | 既存分は動く／比は動かない（PR#46） | rh/overload.ts, rh/deadlines.ts | |
| BT-02 | 処理能力推定 | P1 | 未実装 | - | - | |
| BT-03 | キャパオーバー予兆 | P1 | 一部 | 動かない（PR#46） | rh/overload.ts | 判定 tight だけ。通知なし |
| BT-04 | 締切超過リスク | P1 | 一部 | 既存分は動く | rh/deadlines.ts, rh/overload.ts | 不足分数だけ。リスクの段階は PR#46 |
| BT-05 | 会議欠席延期提案 | P1 | 一部 | 動かない（PR#46） | rh/butching.ts, ios/Plan/LifeDefenseCard.swift | 候補の提示だけ。今日・明日の work 予定に限る |
| BT-06 | 委任再分配 | P1 | 未実装 | - | - | |
| BT-07 | 締切変更 | P1 | 一部 | 既存分は動く／候補は動かない（PR#46） | ios/Tasks/TaskEditing.swift, rh/butching.ts | 自分で延ばす操作だけ。相手への依頼なし |
| BT-08 | 欠席遅延文生成 | P1 | 未実装 | - | - | |
| BT-09 | 外部連絡前承認 | P1 | 未実装 | - | - | 外部連絡の機能自体がない |
| BT-10 | Slackメール | P1 | 未実装 | - | - | |
| BT-11 | 調整後再計算 | P1 | 一部 | 動く | wk/user-tasks.ts | 締切延長・保留の後は再計算。外部調整なし |
| BT-12 | チーム負荷可視化 | P2 | 未実装 | - | - | |
| BT-13 | 共有制限 | P1 | 未実装 | - | - | |
| BT-14 | 外部調整履歴 | P1 | 未実装 | - | - | |
| ME-01 | 構造化プロフィール | P0 | 実装済み | 動く | sb/20261031130642_felsmata_core.sql, ios/Onboarding/OnboardingAnswers.swift | |
| ME-02 | 通話要約記憶抽出 | P0 | 実装済み | 動く | ios/Memory/LocalMemorySession.swift, wk/user-memory.ts | 要約ではなく逐次の事実 |
| ME-03 | 会話横断記憶 | P1 | 実装済み | 動く | ios/Memory/LocalMemoryStore.swift, ios/Memory/MemoryEmbedding.swift | |
| ME-04 | 生活パターン | P1 | 一部 | 動く | wk/sleep-rhythm.ts, ios/Device/CallPlaceLearning.swift | 睡眠リズムの回答と着信傾向だけ |
| ME-05 | 種別実工数学習 | P1 | 未実装 | - | - | |
| ME-06 | 体調と効率の関係 | P2 | 未実装 | - | - | |
| ME-07 | 時間帯と効率 | P1 | 未実装 | - | - | |
| ME-08 | 通知通話反応 | P1 | 一部 | 動く | ios/Device/CallPlaceLearning.swift, ios/Notifications/PostClassPrompt.swift | 着信結果と授業確認の停止だけ |
| ME-09 | 先延ばし要因 | P2 | 未実装 | - | - | |
| ME-10 | 好み価値観 | P1 | 実装済み | 動く | ios/Memory/LocalMemoryModels.swift | |
| ME-11 | 矛盾検知 | P1 | 一部 | 動く | ios/Memory/LocalMemoryModels.swift, wk/presets.ts | 訂正時の置き換えだけ。自動検知なし |
| ME-12 | 古い情報更新無効化 | P1 | 実装済み | 動く | ios/Memory/LocalMemoryModels.swift | 期限・一時／安定・改訂番号 |
| ME-13 | 出所日時 | P0 | 実装済み | 動く | ios/Memory/LocalMemoryModels.swift, sb/20261031131210_felsmata_voice_mvp.sql | |
| ME-14 | 確信度 | P1 | 一部 | 動く | sb/20261031130642_felsmata_core.sql | 旧表の confidence 列だけ。記憶にはない |
| ME-15 | 本人修正削除 | P0 | 実装済み | 動く | ios/Settings/UserMemoryView.swift | 訂正／忘れる／すべて忘れる |
| ME-16 | 外部AI共有範囲 | P1 | 一部 | 動く | ios/Memory/LocalMemoryModels.swift | 同意の区分だけ。共有先がない |
| ME-17 | 基準値更新 | P1 | 実装済み | 動く | ios/Device/StressSignal.swift, wk/health-context.ts | 直近14日で都度計算 |
| ME-18 | 介入最適化 | P2 | 未実装 | - | - | |
| UI-01 | 今日の予定タスク | P0 | 実装済み | 動く | ios/Home/HomeView.swift, ios/Plan/PlanView.swift | |
| UI-02 | 今やること | P0 | 実装済み | 動く | ios/Home/HomeDashboard.swift | |
| UI-03 | コンディション | P0 | 一部 | 既存分は動く／控えめ表示は動かない（PR#46） | ios/Plan/PlanView.swift, ios/Plan/LifeDefenseCard.swift | |
| UI-04 | 週間カレンダー | P0 | 一部 | 動く | ios/Today/TimelineDay.swift, ios/Plan/DeadlineAllocation.swift | |
| UI-05 | タスク一覧Inbox | P0 | 実装済み | 動く | ios/Tasks/TasksView.swift | |
| UI-06 | 計画変更理由 | P1 | 一部 | 動く | ios/Plan/DeadlineAllocation.swift, ios/Plan/PlanView.swift | 配置の理由は出る。変更の差分理由は限定的 |
| UI-07 | 睡眠リズム疲労 | P1 | 一部 | 動く（主睡眠のみ） | ios/Wellbeing/SleepView.swift, ios/Plan/PlanView.swift | 睡眠画面に到達不可 |
| UI-08 | 完了率 | P1 | 実装済み | 動く | ios/Tasks/ProductivityCard.swift, ios/Tasks/TaskBoard.swift | |
| UI-09 | 生活時間配分 | P1 | 未実装 | - | - | |
| UI-10 | 計画実績差 | P1 | 実装済み | 動く | ios/Tasks/ProductivityCard.swift | |
| UI-11 | キャパオーバーリスク | P1 | 一部 | 動かない（PR#46） | ios/Plan/LifeDefenseCard.swift, ios/Plan/LifeDefense.swift | 既存の「あと◯分」は動く |
| UI-12 | AI進捗 | P1 | 未実装 | - | - | |
| UI-13 | 週次月次振り返り | P1 | 一部 | 動く | ios/Records/ProductivityHistory.swift | 過去7日だけ。月次なし |
| UI-14 | 介入履歴効果 | P1 | 未実装 | - | - | |
| UI-15 | Watchアプリ | P1 | 一部 | 動く | native/ios/FELSMATAWatch/WatchCallView.swift | 通話操作だけ |
| UI-16 | ウィジェット・コンプリケーション | P1 | 一部 | 動く | native/ios/FELSMATALiveActivity/TalkWidget.swift | Watch のコンプリケーションなし |
| UI-17 | Live Activities | P1 | 実装済み | 動く | native/ios/FELSMATALiveActivity/FelsmataLiveActivity.swift, ios/Notifications/LiveActivityService.swift | |
| SC-01 | ユーザー別アクセス | P0 | 実装済み | 動く | sb/20261031130642_felsmata_core.sql, wk/auth.ts | 全表 RLS、JWT 検証 |
| SC-02 | 通信保存暗号化 | P0 | 一部 | 未確認 | ios/Calls/CallOutbox.swift, ios/Memory/LocalMemoryStore.swift | |
| SC-03 | Keychain | P0 | 一部 | 未確認 | ios/Auth/AuthService.swift | |
| SC-04 | 生体とタスク分離 | P0 | 一部 | 動く | sb/20261031130642_felsmata_core.sql, wk/planning.ts | |
| SC-05 | 録音文字起こし保存期間 | P0 | 実装済み | 未確認 | wk/voice-cleanup.ts, wk/maintenance.ts | 音声・全文は保存しない。提供元側の削除は未確認 |
| SC-06 | 目的別同意 | P0 | 実装済み | 動く | ios/Settings/DataConsentView.swift, wk/database.ts | |
| SC-07 | 削除エクスポート | P0 | 一部 | 動く | wk/mvp.ts, ios/Settings/SettingsView.swift | |
| SC-08 | 外部AI送信最小化 | P0 | 実装済み | 動く | wk/jev.ts, wk/planning.ts | Jev は区分だけ、Oura 直結の値は AI に送らない |
| SC-09 | MCP細粒度権限 | P1 | 未実装 | - | - | |
| SC-10 | OAuthトークン | P0 | 一部 | 動く | wk/google.ts, wk/scheduler.ts | |
| SC-11 | APIキーシークレット | P0 | 実装済み | 動く | wk/env.ts, native/ios/Config/Secrets.xcconfig.example | 値はリポジトリにない |
| SC-12 | AI操作監査 | P0 | 一部 | 動く | sb/20261101041235_felsmata_plan_adjustments.sql, sb/20261105232630_felsmata_atomic_user_tasks.sql | |
| SC-13 | プロンプトインジェクション対策 | P0 | 実装済み | 動く | wk/presets.ts, wk/conversation.ts | 資料を指示として扱わない指示と、ツール引数の厳格検証 |
| SC-14 | 高リスク承認 | P0 | 一部 | 動く | ios/Calls/VoiceToolDispatcher.swift | |
| SC-15 | 機微情報端末内処理 | P0 | 一部 | 動く | ios/Memory/LocalMemoryStore.swift, ios/Device/StressSignal.swift | |
| SC-16 | 退会消去 | P0 | 一部 | 動く | wk/mvp.ts | |
| SC-17 | 録音明示停止 | P0 | 実装済み | 動く | ios/Calls/CallView.swift, ios/Calls/CallCoordinator.swift | 録音機能はない。通話のミュートと終了 |
| SC-18 | 漏洩異常検知 | P1 | 未実装 | - | - | |
| SC-19 | バックアップ復旧 | P0 | 未実装 | - | 未確認 | コードに該当なし。Supabase 側の設定は未確認 |
| OP-01 | クラッシュ監視 | P0 | 未実装 | - | - | 監視 SDK の利用なし |
| OP-02 | API障害監視 | P0 | 一部 | 未確認 | wk/index.ts | |
| OP-03 | 音声品質監視 | P0 | 一部 | 未確認 | ios/Calls/VoiceResponseWatchdog.swift, ios/SplitVoice/SplitVoiceDiagnostics.swift | |
| OP-04 | AIコスト | P0 | 一部 | 動く | wk/call-budget.ts, wk/jev.ts | |
| OP-05 | モデルプロンプト版 | P0 | 実装済み | 動く | wk/presets.ts, wk/split-voice/runtime-manifest.ts | プリセット版、ツール契約版 |
| OP-06 | 介入アルゴリズム版 | P0 | 実装済み | 動く | wk/planning.ts, wk/jev.ts | rules_version、Jev の schemaVersion |
| OP-07 | AI応答評価 | P1 | 未実装 | - | - | supabase/evaluation は旧アプリ用 |
| OP-08 | 配置評価 | P1 | 未実装 | - | - | |
| OP-09 | 機能フラグ | P1 | 実装済み | 動く | wk/env.ts, wk/life-defense.ts | |
| OP-10 | A/B試験 | P2 | 未実装 | - | - | |
| OP-11 | N=1検証 | P0 | 一部 | 動く | sb/20261101030157_felsmata_productivity_baselines.sql, ios/Tasks/TaskBoard.swift | |
| OP-12 | マイクロランダム化試験 | P2 | 未実装 | - | - | |
| OP-13 | 同期再試行 | P0 | 実装済み | 動く | ios/Calls/CallOutbox.swift, wk/jobs.ts | |
| OP-14 | オフライン登録 | P1 | 一部 | 動く | ios/Calls/CallOutbox.swift, ios/Notifications/PostClassPrompt.swift | 通話結果と授業後の下書きだけ。タスク登録は不可 |
| OP-15 | 重複処理通知防止 | P0 | 実装済み | 動く | wk/jobs.ts, wk/user-tasks.ts | 配信の一意登録、操作ID |
| OP-16 | 課金 | P1 | 未実装 | - | - | |
| OP-17 | 管理者画面 | P1 | 未実装 | - | - | |
| OP-18 | 不具合フィードバック | P0 | 未実装 | - | - | 送信の入口なし |
| YR-01 | 端末内原則・同期最小化（SC-15 P0化） | P0 | 一部 | 動く | ios/Memory/LocalMemoryStore.swift, wk/user-tasks.ts | |
| YR-02 | 生体欠損日の通話補完と計画継続 | P0 | 一部 | 動く | rh/sleep.ts, wk/presets.ts | |
| YR-03 | Watch残量・充電通知・入浴充電 | P1 | 一部 | 動く | wk/presets.ts, rh/day.ts | 入浴時の充電の声かけだけ。残量取得なし |
| YR-04 | MVA（最小行動） | P0 | 一部 | 動く | wk/presets.ts | |
| YR-05 | SNS遮断（FamilyControls等） | P1 | 一部 | 動かない（ビルドフラグなし） | ios/Focus/FocusProtection.swift, native/ios/FELSMATAFocusMonitor/FocusMonitor.swift | 配布権限の申請も要る |
| YR-06 | 深夜SNS連続視聴抑制 | P2 | 未実装 | - | - | |
| YR-07 | ブッチング予兆→承認→出欠変更・送信 | P0 | 一部 | 動かない（PR#46） | rh/butching.ts, ios/Plan/LifeDefenseCard.swift | |
| YR-08 | 辞退文生成の根拠・閾値・品質確認 | P1 | 未実装 | - | - | |
| YR-09 | 辞退後の検証 | P1 | 未実装 | - | - | |
| YR-10 | 金銭報酬 | P2 | 未実装 | - | - | |
| YR-11 | 医療相談勧奨 | P0 | 未実装 | - | - | 設計書 9.2 で未決 |
| YR-12 | 録音同意・機密録音禁止・音声破棄 | P1 | 一部 | 未確認 | ios/Settings/DataConsentView.swift, wk/voice-cleanup.ts | 音声は保存せず同意あり。機密会議・企業ポリシーの扱いなし |
| YR-13 | 音声食事記録・栄養・運動・受診勧奨 | P2 | 未実装 | - | wk/conversation.ts | 食べたかどうかだけ |
| YR-14 | 固定勤務・家事育児・退勤後リカバリー | P1 | 一部 | 動く | ios/Onboarding/OnboardingAnswers.swift, wk/life-constraints.ts | 過ごし方の選択と静かな時間だけ。リカバリー設計なし |
| YR-15 | AIとの段階的な壁打ち・成果物品質評価 | P1 | 未実装 | - | - | |

設計書（`docs/engineering/core-design-2026-12-04.md` 1.2）と判定が違う点は3つ。

- **TM-01 / TM-18**: 設計書は「既存で充足」。コードには「詳細」の項目がなく、優先度は1軸なので「一部」にした。
- **UI-03**: 設計書は「今回実装」。フラグなしで出るのは主睡眠だけなので「一部」にした。
- **HL-18**: 設計書も異常検知は対象外としており、「一部」で一致。

## 5. 参照した要件・仕様ファイル（11/19 版の所在を含む）

- `~/felsmata-req/requirements-v1.md`（v1.0、2026-12-03。§4 の台帳と §5〜§9）
- `docs/engineering/core-design-2026-12-04.md`（PR #46 の設計書）
- **11/19 版（135項目）の所在**: `docs/product/felsmata-product-requirements-2026-11-19.md`。9領域 A〜I の ID 範囲（A01–A26、B01–B15、C01–C12、D01–D19、E01–E12、F01–F12、G01–G19、H01–H08、I01–I12）と MVP の選定だけが書かれている。135項目の1行ずつの一覧はリポジトリ内に見つからない。同ファイル 124 行目が出典を「機能整理表（11月18日）」としており、122 行目に関連の Google ドキュメントへのリンクがある（外部のため未読）。
- `docs/product/felsmata-mvp-requirements.md`（v1.4、2026-11-19。冒頭と改訂履歴だけ確認）
- `docs/engineering/felsmata-requirements-gap-audit-2026-10-31.md`（10/31〜11/1 時点の差分監査。配備・実機の記録は当時のもの）
- `native/ios/README.md`（スクリーンタイム版のビルド手順の箇所）
- `~/felsmata-req/neon-interpretation.md`（11/19 版の所在を探す検索でヒットした箇所だけ）
- 未読: `docs/engineering/mvp-tech-specs-v0.1.md`、`docs/engineering/api-contract-mvp.md`、`docs/product/felstuning-mvp-requirements-v0.1.md`。判定はコードで行った。

## 6. 検証メモ（Grok Bot、2026-12-04 09:20 JST 頃）
- まとめは Mac mini の Claude Code 2.1.336（`claude -p`、読み取り専用ツールだけ許可、Edit/Write 禁止）。出力は req-coverage.claude.md、プロンプトは cov-prompt.md。実行後も worktree は HEAD 826094f・未コミット変更なし。
- §4 の表をスクリプトで数え直した: 301 行・ID 重複なし、要件書の ID 集合と完全一致。実装済み 107 / 一部 97 / 未実装 97。P0 75/45/10、P1 30/49/66、P2 2/3/21（§3 と一致）。
- 優先度は要件書と 300 件一致。SC-15 だけ台帳は P1 だが YR-01 の「SC-15をP0化」に従い P0 で数えている（このため P0 130 / P1 145）。
- 根拠ファイル 358 件はすべて commit 9a1b570 に実在（略記を展開して git ls-tree で照合）。実装済み・一部の 204 件はすべて根拠ファイル付き。
- 抜き取り確認: Apple ログイン（ASAuthorizationAppleID）なし、EventKit 利用なし（google.ts の型名のみ）、MetricKit/Sentry/Crashlytics なし、サブタスク・プロジェクトの列なし、Google カレンダーは calendar.readonly のみ、受診勧奨の文言なし、`LIFE_DEFENSE_ENABLED = "false"`（wrangler.toml:21）。いずれも表の判定と一致。
- TestFlight: state の current.json で 0.1.0 (47)、commit 9a1b570、InternalBeta、phase=distributed（updated_at 2026-12-03T23:33:28Z = 2026-12-04 08:33 JST）。iPhone でのインストール・起動は未確認。
