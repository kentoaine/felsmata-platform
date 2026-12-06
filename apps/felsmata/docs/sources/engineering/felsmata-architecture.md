# FELSMATA 技術構成と実装計画

2026-11-01更新。[MVP要件定義 v1.1](../product/felsmata-mvp-requirements.md)に基づく。手入力をキャラクターとの短い通話に置き換え、自動取得した情報と会話で得た生活文脈を記録・計画・次の介入へつなぐ。**iOS 26／SwiftUI、ElevenLabs Agents Swift SDK／WebRTC、OpenAI Responses API＋構造化出力、Google Calendar API、Supabase、Cloudflareは本人承認済み。VoIP着信も必須。**

PR #8〜#13はmainへ反映済み（現在`292a810`）。Googleログインのnonce不整合を修正したTestFlight **0.1.0 (4)を、2026-11-01 00:45:45 JSTに同じ2名の内部グループへ配布**し、`VALID`・`IN_BETA_TESTING`と割当を確認した。追加改修を含む**0.1.0 (5)を2026-11-01 06:37:10 JSTに同じ2名へ内部配布し、`VALID`・`IN_BETA_TESTING`・同グループ割当を確認済み**。**本人（A）はbuild 5でGoogleログイン・通話・保存まで成功したと報告した。** この報告は睡眠目標の取得・保存内容、計画反映、HealthKit実値・背景同期、Calendarのserver code交換、VoIPやBの導入までを確認したものではない。

PR #12の健康データの状態・再試行、天気／カレンダー障害からの通話・記録更新の独立、Oura専用連携と利用制限はmainへ反映済み。専用migrationは計6本、16表のRLSを本番適用し、Worker `fe8eef84-cfc7-4006-9871-7aaf7b9e11b3`を配備した。**本番の合成ユーザー2名によるAPIスモーク9チェックと削除を完了**したが、実機の音声・健康・通知の成功を示すものではない。詳細は[統合検証記録](felsmata-integration-verification-2026-11-01.md)、以前の監査は[差分監査13章](felsmata-requirements-gap-audit-2026-10-31.md#13-mvp実装後の追加差分2026-10-31-2321-jst)へ分けて記録する。

今回の会話・画面・健康を使う計画の追加改修は`fix/felsmata-conversation-and-day-view`上で検証中であり、main未反映・Worker未配備・新iOS未配布。以下の本番・配布状況に含めない。[フィードバック対応記録](felsmata-feedback-2026-11-01.md)へ分けて記録する。

## 1. 目標構成と現在地

```mermaid
flowchart TD
    App["iOS 26 / SwiftUI【コード実装済み】<br/>ホーム・2Dキャラクター・通話・記録・生産性"]
    Device["HealthKit / 位置・天気【main反映済み】<br/>14日集約・状態/再試行・背景Observer / 実機未確認"]
    HealthFilter["健康同期の出典境界【サーバー適用済み】<br/>v2: Oura書込みのヘルスケアを含む（HRVは除外）/ 版を検証"]
    Oura["Oura専用OAuth / PKCE【コードあり・無効】<br/>専用認証情報と提供元の保存許諾待ち"]
    OuraStore["Supabase Oura専用2表【適用済み・連携無効】<br/>有効化後の保存・表示専用 / AI・計画へ渡さない"]
    Call["音声接続【コード実装済み】<br/>ElevenLabs SDK / WebRTC / CallKit / PushKit"]
    Worker["Cloudflare【新版配備・合成API検証済み】<br/>fe8eef84 / API・Queue・2 DO"]
    Maintenance["MaintenanceScheduler【認証API到達済み】<br/>5分削除・JST05時sweep / alarm・job未確認"]
    DB["Supabase【合成保存・分離・削除確認済み】<br/>専用6 migration / 16表RLS / 実機受入は別"]
    Calendar["Google Calendar【設定済み / 実連携未確認】<br/>iOS・Web client＋Supabase許可 / 外部Testing・3名"]
    Eleven["ElevenLabs【短期token発行確認済み】<br/>Luna＋Honoka / 本人がbuild 5通話成功を報告"]
    AI["OpenAI Responses【Worker設定済み】<br/>計画gpt-6-luna採用承認 / 本番推論未確認"]
    APNs["APNs VoIP / 通常通知【鍵設定済み】<br/>Production・FELSMATA限定 / 実着信未確認"]
    DeviceTest["TestFlight 2名【0.1.0 (5) 内部配布済み】<br/>本人のログイン・通話・保存成功報告 / B未確認"]
    Smoke["本番合成API検証【9チェック成功】<br/>2名・実データ/音声なし / 全合成データ削除済み"]

    Device --> App
    Device -->|"クラウドへ送る集約だけ"| HealthFilter
    HealthFilter --> Worker
    Oura -.->|"提供元条件と本人同意が整った後"| OuraStore
    OuraStore -.->|"表示"| App
    App <-->|"Googleログイン / 本人セッション"| DB
    App <-->|"同意・記録・計画"| Worker
    Worker -->|"認証後ensureScheduled"| Maintenance
    Maintenance -->|"Queue / Cron不要"| Worker
    Worker -->|"Queue処理 / 終了済みの専用Agent会話を削除"| Eleven
    App <--> Call
    Worker <-->|"本人ごとの記録・回数・報酬"| DB
    Smoke -->|"同意・健康保存・未連携計画・token・failed再送"| Worker
    Smoke -->|"各JWTで相互RLS確認 / runの2名だけ削除"| DB
    Calendar -->|"選択した予定のみ"| Worker
    Worker -->|"短期会話token"| App
    Call <-->|"WebRTC音声 / 構造化client tool"| Eleven
    Call -->|"構造化結果 / 保護された再送待ち"| App
    Worker <-->|"同意済み文脈 / Oura除外 / 候補選択"| AI
    Worker --> APNs
    APNs -->|"PushKit着信 / CallKit応答"| Call
    App -.-> DeviceTest
    APNs -.-> DeviceTest

    classDef implemented fill:#dff5eb,stroke:#227958,color:#10271e;
    classDef unconnected fill:#fff2cc,stroke:#9a6b00,color:#302400;
    classDef applied fill:#d9efff,stroke:#21639a,color:#123045;
    classDef unverified fill:#e6eafb,stroke:#5266a6,color:#17233d;
    classDef verified fill:#d4f1f4,stroke:#117983,color:#10353b;
    class App,Device,Call implemented;
    class Calendar,AI,APNs,HealthFilter applied;
    class DB,Worker,Eleven,Smoke verified;
    class Maintenance,Oura,OuraStore unconnected;
    class DeviceTest unverified;
```

緑はコード実装、水色は設定・配備確認、青緑は図に記した範囲の本番合成API検証または本人の成功報告あり、黄は有効化や自動実行の確認が残る範囲、薄紫は配布・実機受入の段階を示す。合成API成功もアプリからの保存や音声・通知の成功を示さない。**コード、配備、合成API検証、実機受入は独立した状態**として扱う。Ouraの点線は条件が整った後の保存・表示経路で、現在の有効な接続ではない。

## 2. 採用するAPIと責務

| 層 | 実装した方式 | 残る接続・受入 |
|---|---|---|
| iPhone | GoogleSignIn 9.0.0 + Supabase Swift、新SwiftUI。試行ごとの安全なnonce生成、GoogleへSHA-256、Supabaseへraw nonce。修正をbuild 4へ配布 | 本人のGoogleログインはbuild 5成功報告あり。Calendar server code交換、もう1名の導入は未確認 |
| 音声 | ElevenLabs Swift SDK 3.4.0 + LiveKit 2.13.0、短期conversation token、CallKitの音声セッション。Luna＋Honokaの専用Agent設定をGET確認 | 短期token発行は本番合成ユーザーで確認済み。本人はbuild 5の通話・保存成功を報告。保存項目の内容、Bの受入、終了後の記録削除は未確認 |
| 統合推論 | 本人承認済み`gpt-6-luna`、Responses APIの構造化出力、`store:false`、同意再確認、候補外出力の排除。Worker設定済み | 本番の推論経路、実際の生活計画での品質・遅延・利用量 |
| データ | 専用6 migration・16表RLSを本番適用。合成健康保存、各JWTでの相互読取拒否、合成データ削除を確認 | 本人のbuild 5保存成功報告あり。保存内容、2名の分離・削除は未確認 |
| 自動実行 | Worker・Queues・ユーザー別DO・MaintenanceSchedulerを配備。Cronを使わずalarmで朝計画・定期削除、通話直前も再同期 | 初回認証済みAPIには到達済み。alarm・Queueの実ジョブは未確認 |
| Google予定 | Calendar API有効、iOS／Web clientとSupabase許可設定済み。一覧選択・読取・ページング・接続解除、予定種類と拘束性を別に保持 | Calendarのserver code交換と同一アカウントの紐付け、選択範囲、Testingで7日失効した後の再連携 |
| 現地の天気 | 位置情報 + Open-Meteo、気温・湿度・気圧・取得時刻の表示と計画入力 | 権限拒否・古い場所・通信断・実機の背景制約 |
| HealthKit（今回の改修） | 許可要求の再試行、読取／同期／背景登録の状態表示、古い所有者・撤回後の結果を破棄。build 5の集約は既知のOura由来データを除外。11月10日以降の集約は§4の`healthkit_v2`に従う | サーバー適用と出典版付き合成保存は確認済み。build 5配布済み、実機の拒否・欠測・背景更新・送信境界は未確認 |
| Oura（今回の追加） | 専用OAuth／PKCE、接続・集約用2表、状態／同期／解除UI。AI・生活計画から分離 | 専用認証情報と提供元の保存許諾未確認で無効。利用者の同意だけでは有効化しない。実接続も未確認 |
| 着信・通知 | APNs VoIP、PushKit、CallKit、通常通知による話せる時刻の相談。Bundle・3能力・App Group、Productionの専用鍵とWorker設定済み | 実token登録、APNs送信、ロック画面からの双方向会話 |

OpenAIは生活文脈からルール生成済みの休憩・タスク・散歩候補を選ぶ実装。睡眠・食事・拘束予定などの制約はコードが最終判断し、AI失敗時はルールへ戻す。カレンダーの初期分類もコードにあり、本人の訂正を優先する。自由な推論だけで全予定や通話時刻を決める構成にはしていない。

生活計画と音声会話のモデルは`gpt-6-luna`、声はHonoka（`5I5dvUIAoHkJi5p41hL1`）を本人承認済み。専用Agent「FELSMATA MVP」（`agent_9401m692ntt8e5h8cszra5jfksym`）の設定をGETで確認した。Luna＋ZRMの制約を調査した結果、本人は録音OFF・文字起こしの一時保持後の削除を許容し、ZRM無効・保持0日を採用した。Qwenは不採用で、空の診断Agentも削除済み。Workerの設定を適用し、本番合成ユーザーで短期token発行まで確認した。この合成検証のtokenは音声SDKへ渡していない。その後、本人はbuild 5で通話・保存成功を報告した。[モデル選定記録](../product/felsmata-model-selection-2026-10-31.md)、[声の選定記録](../product/felsmata-voice-candidates-2026-10-31.md)を参照する。追加学習・メール取得はMVPに含めない。

公式仕様: [ElevenLabs Swift SDK](https://github.com/elevenlabs/elevenlabs-swift-sdk)、[WebRTC token API](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get-webrtc-token)、[OpenAI Responses API](https://developers.openai.com/api/reference/responses/overview)、[Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)。API仕様の確認と、FELSMATAの動作確認は分ける。

## 3. 音声通話とVoIP

### 実装した通話経路

1. ホームの「話す」またはPushKit着信から開始する。Workerは本人セッション、保存・外部AI同意、当日枠、Agentと非保存設定を確認し、予約と短期tokenを返す。秘密APIキーはiPhoneへ渡さない。
2. CallKitの音声セッションが有効になってからElevenLabs / LiveKitの音声を開始する。接続・聞き取り・応答・切断・保存待ちを画面と2Dキャラクターへ反映する。上限は180秒。
3. Agentの`record_life_context` client toolが確認済みの生活情報とタスク更新を端末へ渡す。端末とWorkerの両方で許可項目と値を検証し、全文文字起こし・音声原本を保存APIへ受け付けない。AgentからWorkerへ直接送るWebhookを現行の主経路とはしていない。
4. 端末は所有者別の再送待ち領域へ構造化結果を保持し、終了APIでSupabaseへ確定する。iOSのファイル保護とバックアップ除外を使い、token・音声・全文は保持しない。`queued`は保存待ちであり、DBの保存済み表示はサーバー成功後に限る。
5. 実際の本人発話と応答が成立した通話だけを計上する。不在・拒否・接続失敗・冒頭挨拶だけの状態は消費しない。会話結果・回数・報酬は同じsession IDの再送で二重計上しない。
6. 保存後に計画を再生成し、次回の会話へプロフィール・記録・タスク・予定・天気・計画を引き継ぐ。`delete_life_record`は本人が依頼・確認した既存記録だけを対象にし、削除後は派生情報を再構築する。

プリセットは`onboarding`、`morning`、`gap`、`task_check`、`bedtime`、`schedule_change`の6種類。目的・質問・保存項目・バージョンを保持する。取得済みの回答を繰り返す代わりに、変化と不明点を1〜2テーマに絞る。

今回の改修では、Calendar未接続や取得障害を状態付きの文脈として扱い、手動通話を不要に止めない。予定の安全を確認できない取得障害時は自動着信を抑制する。端末の健康・天気取得が失敗しても、保存済み記録と今日の計画の再取得を独立して実行する。音声SDKのエラー通知が切断を伴わない場合も終了・予約解放へ進み、双方向会話が成立していた結果は一度だけ保存する。Google未連携での計画取得と短期token発行は本番合成検証で確認済み。この合成検証はCalendar取得障害や実機UIの受入を示さない。本人のbuild 5通話・保存成功報告とは分けて記録する。

通話開始の応答を失った場合に備え、`GET /v1/calls/pending`と端末の開始記録を照合する。`requestId`と端末で生成・保存した`attemptId`の両方が一致する予約だけを回収し、成立済みの構造化結果を先に再送する。同じ着信を別端末が応答しても1つの接続試行だけがtokenを取得し、他端末の失敗報告でその会話を閉じない。予約は消費済み回数と分ける。これらの競合はWorker・SQL・iOSの自動テストで検証したが、2台の実機での応答ロスト・復旧は未確認。

### VoIPの完成条件

**v1.1ではVoIP必須。30分で通常通知へ切り替える旧条件は廃止した。** 通常通知は長時間予定の日に話せる時刻を尋ねる補助手段。ロック画面着信の代用として完成扱いにはしない。

PushKitからCallKitへ着信を報告し、起動時の認証・同意復元を経て応答するコードがある。Workerは着信直前に同意・予定・静かな時間帯・枠・予約世代を確認する。APNs payloadには着信ID等だけを含め、健康・予定の本文を入れない。同じ機会を重複送信せず、不明な送信結果でも自動掛け直ししない。

**実機未確認:** TestFlightのAPNs production環境、ロック画面・背景・アプリ未起動での着信、応答後の音声、拒否・不在・他の通話・通信断、切断後保存。自動テストは状態遷移と競合処理の証拠であり、実着信の受入を代替しない。PushKitを汎用の背景更新には使わない。[Apple PushKit](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit)、[LiveKit CallKit統合](https://github.com/livekit/client-sdk-swift#integration-with-callkit)

APIの詳細な入出力は[Worker README](../../apps/felsmata-worker/README.md)を正とする。主要経路は`/v1/mvp`、`/v1/consent`、`/v1/presets`、`/v1/calls/start`・`finish`・`pending`、`/v1/plan/today`、`/v1/records`、`/v1/account`。タスクは通話終了時に事実記録と一緒に更新する。

## 4. 朝の自動同期

### Googleカレンダー

本人が一覧から選んだカレンダーだけを、Workerがrefresh tokenで読み取る。ユーザー別DOの朝のalarm、MaintenanceSchedulerの予備sweep、通話直前の再計画を実装・配備した。初回のログイン・連携・同意後は、アプリを毎朝開かなくても更新できるサーバー側の経路を持つ。カレンダーへの書き込みは行わない。

予定種類と拘束性を別に判定する。終日締切は空きを塞がず、終日勤務・旅行と不明な終日は保守的に塞ぐ。本人の回答で訂正できる。リズム計算側も固定の終日予定を無視しないように修正した。長時間予定の日は存在しない休憩を作らず、通常通知・次の会話で話せる時刻を確認する。

`com.felsmata.app`用の現行iOS OAuth clientの識別部は`16elj14tnnvqurod2699sufq83euiffs`。以前の`eup…`登録は現行一覧に見つからず、ローカル設定は現行clientへ更新済み。新Web clientの識別部は`0qmaavap1g57lska7dnmjjmhne8jsklp`。Supabaseの受入client ID一覧は既存Web `m5…`を先頭に保って新2件を追加し、保存後の再読込まで確認した。既存secretとnonce設定は維持した。

Calendar APIは有効。OAuth公開状態は外部Testingで、本人を含む3名がテスター登録されている。Calendar権限を含む外部Testingのrefresh tokenは7日で失効するため、アプリのログイン状態とカレンダー再認証を分けて扱う。[Google公式のOAuth失効条件](https://developers.google.com/identity/protocols/oauth2#expiration) 有効なserver codeの交換・選択カレンダー取得・翌朝更新は未確認。架空codeの`invalid_grant`応答は、本番の本人認証成功として扱わない。[カレンダー一覧](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list)、[events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list)

CronはFreeアカウントの上限で登録できなかったため、`MaintenanceScheduler`のalarmへ置き換えた。他アプリのCronは変更せず、このWorkerは`crons = []`。初回の認証済みAPIアクセスで固定singletonを起動し、以降は端末を閉じても5分ごとの終了済み会話削除とJST 05:00の日次sweepを継続する。Queue送信前に次回alarmを永続化し、enqueue失敗は1分後に再試行する。**本番スモークで初回の認証済みAPIに到達した。alarmの実発火・Queue処理・定期削除・翌朝sweepは未確認。** `/health`や未認証アクセスは起動条件にしない。[Workerの自動実行仕様](../../apps/felsmata-worker/README.md#自動実行とvoip)

### HealthKit

睡眠・心拍・HRV・歩数に運動時間を加え、最大14日分を日次集約する。`HKObserverQuery`と背景配信で更新を検知し、集約を再計算・同期するコードがある。差分取得の`HKAnchoredObjectQuery`を実装済みとはしていない。利用者・世代の切替、同意撤回、停止と更新の競合を扱い、古い利用者の結果を次の利用者へ送らない。

取得時刻だけでなく、実際の睡眠終了時刻・対象日から鮮度を判定する。14日傾向と「直近の夜の状態」を分け、今日再同期した古い睡眠を今朝の実績へ読み替えない。欠測は通話で確認できるよう計画へ残す。

今回の設定UIは「読み取りを許可・再確認」「健康記録を再同期」を持ち、端末の読取確認・サーバー同期・背景登録を別に表示する。許可要求の完了は全項目の読取許可を意味せず、HealthKitの空データと拒否は区別できない。未対応端末や取得失敗を、空の正常同期に見せない。保存同意が最終再取得で撤回されていた場合も表示と背景状態を消去し、古い非同期結果で復活させない。

2026-11-10からの`healthkit_v2`では、Ouraアプリがヘルスケアに書いた睡眠・歩数・安静時心拍も集約に含め、HRVと体のサインだけ既知のOura由来を除く（[記録](felsmata-call-oura-life-context-2026-11-10.md)）。以下は`oura_excluded_v1`導入時の記録。HealthKit由来のうちOuraと判別できる出典は、端末表示に残してクラウド集約・AIから除外していた。除外済み集約の版`oura_excluded_v1`をiOSとWorkerで検査するコードを追加した。版のない旧クライアントの健康同期は426 `health_update_required`で止め、DBの`source_policy`でAI・計画・新規報酬の対象を選ぶ。DOの計画キャッシュにも健康ポリシー版を持たせ、旧形式の計画は返さない。migration・Workerを本番反映し、出典版付きの合成健康データ保存を確認した。旧iOSは更新が必要で、build 5は配布済み。出典が失われた転記・間接由来まで完全に判別できるとは保証しない。

端末ロック、OSの背景実行判断、Watch転送で遅延しうるため、毎朝一定時刻の最新値到着は保証しない。背景での起動・Observer登録・再同期は実機受入が残る。[HealthKit背景配信](https://developer.apple.com/documentation/healthkit/hkhealthstore/enablebackgrounddelivery(for:frequency:withcompletion:))、[Observerと実機](https://developer.apple.com/documentation/healthkit/executing-observer-queries)

### Ouraの直接連携

PR #12でFELSMATA専用OAuth／PKCEと`felsmata_oura_connections`・`felsmata_oura_daily`、睡眠・歩数・運動・睡眠時心拍・HRV（RMSSD）の取得・状態表示・解除を実装した。既存FELSTUNINGの連携は流用・変更しない。専用認証情報と、提供元がFELSMATAの保存を認める条件の確認が揃うまで`OURA_API_STORAGE_APPROVED`は無効のままとする。

[Oura API and MCP Agreement（2026-06-08）4(d)](https://cloud.ouraring.com/legal/api-agreement)はOura APIデータのAI入力を制限しているため、Oura直接取得値はOpenAI・ElevenLabs・生活計画へ渡さない。将来有効化する場合も保存・表示専用とし、利用者の個別同意を取る。提供元の許諾確認は利用者の同意とは別であり、設定が揃っていない現在は接続ボタンを無効化する。専用2表の本番適用・実OAuth・実データ表示の確認は、統合検証記録で個別に確定する。

### 位置情報・天気

現在地または最後の場所からOpen-Meteoを取得する。場所の取得時刻と天気の観測時刻を保持し、画面・計画で未取得／古い値を区別する。Workerへ渡すのは天気集約と時刻であり、精密座標ではない。古い天気は最新として提案に使わず、確認質問に戻す。背景で常に最新の位置を得られる構成とはしていない。

## 5. 通話の回数とタイミング

- 基本3回、歩数目標達成で+1、運動時間目標達成で+1、合計最大5回。追加分は本人発信のみで、日付をまたいで繰り越さない。
- 本人と通話で決めた目標を、当日のHealthKit集約で確認する。同じ利用者・日・目標による加算は一度。目標未設定・未取得を未達や基本枠利用の禁止にしない。
- 朝1回の機会と日中の空き時間を計画する。夜は任意。成立数と着信試行数を分け、出るまで繰り返し呼び出さない。
- 並行開始はサーバーの予約・行ロックで制御する。実成立数と未確定予約をUIでも区別する。課金される接続時間は成立回数と別に確認する。
- 背景ジョブは利用者ごとの同意と予約世代を再確認する。古いQueueや同意撤回後の予定を実行しない。

回数・報酬・削除に関する専用migration 4本は本番適用済み。個人データのない一時PostgreSQLで3 SQL suiteが成功し、本番はメタデータ・RLS・権限・適用履歴だけを確認した。本番の利用者データでの動作確認は未完了。[DB適用記録](../../apps/felsmata-worker/DEPLOYMENT.md)、[Queuesの再配信](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)

## 6. 同意と共通DB

保存と外部AI利用の同意を分け、事前説明・保存期間（本人が削除するまで）・撤回を実装する。健康は日次集約、通話の保存は許可された構造化情報だけを扱う。計画用OpenAI Responsesには構造化文脈を送り、`store:false`を設定する。音声サービスでは、音声認識による一時文字起こしと会話用LLMの処理が必要になるため、全経路を「構造化データだけ」と説明しない。音声原本・全文をFELSMATAの保存APIへ渡さず、健康情報・秘密値をログへ出さない。

Supabaseの共有DBを各サービスが本人の文脈を参照するために使い、利用者同士の個人記録共有は行わない。新14テーブルの所有者RLSと明示的な非匿名条件は本番適用済み。Workerには所有者を強制するDB層がある。クライアントが回数・報酬を直接増やす経路を設けない。ログアウト・利用者切替・同意撤回時の端末同期と通話再送を抑止する。

記録単位の確認・訂正・削除、FELSMATAの全データ削除を実装する。現在の削除APIは共有Supabase Authの本人IDとFELSTUNING側のデータを残すため、FELSMATA内の利用終了と共有IDの削除を混同しない。削除後に派生記録や再送待ちが復活しないことも受入対象とする。持続的な`context_epoch`とDBトランザクション、DOの世代確認により、同意撤回・削除中に待機していた計画生成やGoogle連携・健康更新の古い結果を保存しない。本人が指定した通話時刻は自動の再計画で上書きしない。

ElevenLabs専用Agentの録音OFF・保持0日・音声／文字起こし削除有効・ZRM無効を設定生成、検証し、実AgentのGETと照合済み。終了状態の通話だけを5分ごとに削除するWorker処理も配備した（最大30件／回、別Agentと通話中は除外）。MaintenanceSchedulerの起動と実際の削除完了は未確認。本人承認の一時保持後削除はZero Retentionや内部ログ・バックアップの即時完全消去と同義ではない。[ElevenLabs retention](https://elevenlabs.io/docs/eleven-agents/customization/privacy/retention)

追加学習やfine-tuning履歴移行はMVP対象外。旧Personal Tuningは候補順位補正・推論評価であり、追加学習済みモデルの存在を示さない。

## 7. 認証・配備の現在地

2026-11-01までの開発セッションで得た結果。秘密値・個人メール・利用者の記録本文は掲載しない。

| 対象 | 確認済み | 未完了・未確認 |
|---|---|---|
| Supabase | 専用6 migration・16表RLSを本番適用。合成2名のパスワード認証、健康保存、各JWTで相互RLS空結果、全合成データ・Authユーザー削除を確認 | 本人はbuild 5でログイン・通話・保存成功を報告。保存内容と2名の分離・削除は未確認 |
| Google | 現行iOS／新Web client作成、Supabase受入IDを既存先頭のまま2件追加・再読込確認。Calendar API有効、外部Testing・本人含む3テスター。本人のbuild 5 Googleログイン成功報告あり | Calendarのserver code交換・更新・選択カレンダー取得、7日失効後の再連携 |
| OpenAI | キー読取HTTP 200。計画`gpt-6-luna`採用承認済み、合成4ケースの1回スモーク成功。Workerへ設定 | Workerからの本番推論、実データでの品質、残クレジット・適用範囲 |
| ElevenLabs | Honoka＋Lunaの専用AgentをGET照合。認証必須・180秒・録音OFF・保持0日・削除有効・ZRM無効、Worker設定済み。空のQwen診断Agentは削除済み。本番合成ユーザーの短期token発行を確認、音声は開始せず | 本人のbuild 5通話・保存成功報告あり。保存内容と終了後の実削除は未確認 |
| Cloudflare | Version `fe8eef84-cfc7-4006-9871-7aaf7b9e11b3`配備成功。2 DO、Queue producer／consumer。本番合成APIスモーク9チェック成功、初回認証済みAPI到達 | maintenanceの実alarm・Queue job、翌朝更新、実通知 |
| Apple / APNs | Bundle ID `MJ9389M47K`（`com.felsmata.app`）・3能力・App Group、ASCアプリ`6829217374`。Production専用APNs鍵`P5S62KQYV2`（topic `com.felsmata.app`）を作成しWorker登録。build 5の`VALID`・`IN_BETA_TESTING`と同じ2名の内部グループ割当を確認 | 本人のbuild 5ログイン・通話・保存は成功報告あり。もう1名の導入、実tokenへのVoIP送信と実着信は未確認 |

専用内部グループ「FELSMATA 本人テスト」（`003c6cef-29cb-43c3-a48e-47cb8dd76a1f`）は本人と最初の利用者の2名のまま。build 2は`ITMS-90683`で拒否され、成果物と`apple_rejected`履歴を保持した。カメラ目的文字列を修正したmain `dde0046`由来のbuild 3は00:07:44 JSTに配布したが、本人の実機Googleログインでnonce不整合が発生した。PR #11はGoogleSignIn 9.0.0のnonce指定APIを使い、同じ試行のhash/rawをGoogle／Supabaseへ対応させる。Supabaseのnonce検証設定は緩めていない。

修正を含む**build 4は2026-11-01 00:45:45 JSTに`VALID`・`IN_BETA_TESTING`・同グループ割当を確認**した。PR #10〜#13を反映した現在のmainは`292a810`。build 4単独の実機再確認記録はなく、後続build 5について本人がGoogleログイン・通話・保存成功を報告した。Bの導入と一連の受入は未確認。追加改修を含む0.1.0 (5)を2026-11-01 06:37:10 JSTに同じ2名へ内部配布し、`VALID`・`IN_BETA_TESTING`・同グループ割当を確認済み。App Store審査提出・公開は未実施。

Worker URLは[https://felsmata-worker.kento-kaduno-lp.workers.dev](https://felsmata-worker.kento-kaduno-lp.workers.dev)。以前の公開HTTP検証で`GET /health`の200、`GET /v1/mvp`の認証なし401 `missing_token`・無効token401 `invalid_token`を確認した。今回の新版では合成2名で認証後の同意・保存・計画取得・短期token発行・failed終了再送・削除も確認した。maintenanceの認証起動経路には到達したが、alarm・jobの実行は別途確認が残る。[DB・Worker適用記録](../../apps/felsmata-worker/DEPLOYMENT.md)

読取HTTP 200はキーがそのAPIへアクセスできた証拠であり、音声会話・推論・残高・本番接続全体の確認ではない。以前のElevenLabs 401という監査結果は履歴として残し、現在の状態として引用しない。

## 8. 画面・素材

新アプリの入口は`native/ios/FELSMATA`。ライトは白背景、ダークはネイビーのグラデーションとし、FELSMATAの色トークンとiOS 26 Liquid Glassを使用する。透明度低減・文字拡大・Reduce Motionに対応する分岐がある。両モードの画面確認と実機での操作・音声状態の確認を分ける。

ホームには実通話につながる「話す」、残回数・追加枠・読込／未接続／エラー、キャラクター、今やること、天気、今日のタイムラインを実装した。既存の天候・気温・湿度・気圧表示と健康グラフを維持する。表情、浮遊、聞き取り・応答反応、画面遷移、スケルトンがあり、キャッチコピーは置かない。口パクは初回必須ではない。

専用2D画像は[Character_asetts](../../Character_asetts/)に顔10枚・全体20枚があり、[Asset Catalog](../../native/ios/FELSMATA/Resources/Assets.xcassets/Character/)は顔10種類を保持する。全素材の存在を全表情の画面接続完了とは扱わない。本人の新しいフクロウ画像を不透明な1024×1024へ整え、追跡対象の[AppIcon.png](../../native/ios/FELSMATA/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png)へ反映済み。ホーム画面・App Store Connect・TestFlightでの最終表示は未確認。

タスクは不明な見積もりを25分とし、食事・睡眠・固定予定を削らず空き時間へ分割する。入浴は就寝1.5〜2時間前の変更可能な候補で、充電・装着再開は本人の状況を確認する提案にする。夜の軽い運動を一律排除せず、睡眠の鮮度・負担を考慮する。

記録画面は日・過去7日の生産性を表示する。予定時間と本人申告の実績を別にし、不明を0や計画時間へ置換しない。完了数、進行中・延期、残り時間を示し、総合生産性スコアは作らない。会話からの更新が実DBを経て表示されることは実機受入で確認する。

## 9. 検証と残る完成手順

2026-10-31時点の検証履歴はiOS単体55件、Rhythm31件、Worker93件と型検査・Wrangler dry-run、配布CLIのPython11件・Ruby29件（203 assertions）、一時PostgreSQLで3 SQL suite。これは今回のHealthKit・Oura・通話連携改修を含む最終件数ではない。今回のスモーク補助ツールはPython 21件成功。本番合成APIスモークは9チェック成功し、全合成データ・ユーザーを削除済み。その他の新しい自動テスト、Agentのテキスト検証、本番適用、配布の結果は[統合検証記録](felsmata-integration-verification-2026-11-01.md)で確定する。合成テストは実Google OAuth・マイク／WebRTC・実機VoIP・利用者の生活データの成功を代替しない。

本番スモークでは、同意前の健康・通話と保存同意だけの通話をHTTP 403＋JSONの`error=consent_required`完全一致で確認した。合成健康保存、各JWTの相互RLS空結果、Google未連携の今日の計画取得、短期token発行、音声を始めない`failed`終了の再送で予約解放・回数不変、全合成データ・Authユーザー削除までを検証範囲とする。計画取得はルールへのフォールバックでも合格となるため、これだけでOpenAIによる本番推論の成功とはしない。

1. 本人のbuild 5 Googleログイン成功報告に続き、Calendarのserver code交換と選択カレンダー同期を確認する。外部Testingの7日失効と再認証も確認する。
2. 本人の通話・保存成功報告に続き、睡眠目標の取得・保存内容、計画反映と次の介入まで確認する。maintenanceの実alarm・定期削除・翌朝sweepも確認する。
3. もう1名のインストールを確認し、両名が登録済みProduction APNs鍵を使って実機でVoIP着信から会話まで通す。
4. 通信断・応答ロスト・再送・日付変更・利用者切替・同意撤回・削除、健康の背景同期と情報の古さを確認する。
5. 両外観のUIと反映済み新アイコンの表示を含め、[2名の実機受入手順](felsmata-device-acceptance.md)で要件AC-01〜10を確認する。期待結果を実績とみなさず、各利用者の未実施・成功・失敗を分けて記録する。

本人申告のクレジットはElevenLabs・OpenAI各約15,000円相当。残高や失効日を確認済みとはしない。想定接続時間は2名×3回×2分×30日なら360分/月、最大2名×5回×3分×30日なら900分/月だが、課金対象・モデル料金とは分けて評価する。配布成功、実機の一連動作、生活習慣の変化はそれぞれ別に報告する。評価専用の日報・入力フォームは作らない。

## 10. 睡眠モードの扱い

初回は本人の起床・就寝時刻を通話で設定し、その時間帯を着信前に検査する。ほかのアプリの通知設定や集中モードを直接変更することを完成条件にしない。

Focus Filter、App Intentsとショートカット、AlarmKitは後続のP1。初回の静かな時間帯の尊重と、OSの集中モードを操作する機能の実装を混同しない。
