# 実装済みの JSON 契約

2026-10-29。JSON Schema draft 2020-12。`examples/` の `schema` / `value` は文書用の包みで、HTTP の本文は `value` のみです。Jev の native 例は実際の provider envelope をそのまま示します。認証情報・ユーザー ID は本人用 HTTP 入力から受け取りません。サーバーが認証済みの principal を使用します。

| 機能 | 入力 | 出力 |
| --- | --- | --- |
| `POST /v2/assistance` | `assistance-request.schema.json` | `assistance-result.schema.json` |
| Worker → OpenAI Responses の `input` JSON | `composition-input.schema.json` | `composition-output.schema.json` |
| `PUT /v2/meeting-feedback/:eventId` | `feedback-request.schema.json` | `feedback-result.schema.json` |
| `PUT /v2/notification-preferences` | `notification-preferences-request.schema.json` | `notification-preferences-result.schema.json` |
| `PUT /v2/meeting-preferences/:eventId` | `meeting-preferences.schema.json` | 同じ値と `revision` |
| `PUT /v2/advance-warning-preferences` | `advance-warning-preferences-request.schema.json` | 保存値、`revision`、`generation`、`updated_at`、`policy_version`、`daily_limit`、`budget_configured` |

`GET /v2/advance-warning-preferences` はさらに `effective_enabled`、`available_calendars: [{id,title,source}]`、`available_series: [{key,title,calendar_id}]` を返します。カレンダー ID は `source:calendar_id`、系列 key は所有者・提供元・カレンダー・提供元系列 ID を元にしたハッシュです。予定名だけでは同じ定例と判定しません。

## 判断と文面

`schema_version: 3` の判断は、外部 Jev API そのものではなく Worker が検証して返す契約です。Jev は既存の native `model/state/questions` と `answers.action/reason` の Choice 形式を使います。`examples/jev-native-*.json` はその形を示し、説明文は短縮しています。実際の instructions/criteria は `worker/src/team/decisions.ts` の `purposeJevRequest` が生成します。モデル pin は `jev-1.13.0`、OpenAI は既存の `gpt-6.1-sol` を維持します。

- `pre_check`: 本人への事前確認。action と reason の confidence が両方 0.75 以上。
- `advance_warning`: 明示的に許可されたチャンネル・カレンダー・任意の系列への事前警告だけ。両 confidence が 0.90 以上、本人の現地日付ごとに最大 2 件。外部公開の `/v2/assistance` はこの purpose を受け付けません。
- `manual_assistance`: 本人の無理ぽ操作後の相談文支援。`decision` は要求された `absent` / `reschedule` / `async`。送信には本人の確認が必要です。

支援が成立するのは `status: supported` のときだけです。判断は 5 分で期限切れになり、`expires_at` が最終的な期限です。`expires_in_seconds` は作成時の TTL。`insufficient_evidence`、`unavailable`、`abstained` では AI 文面を作らず、本文が空の本人記入エディターになります。`requires_confirmation` は互換用の別名で、`requires_user_confirmation` と同値です。どの経路もカレンダーを自動変更しません。

サーバーが採用する根拠は、同じ提供元・測定方式の過去 3 日以上の基準に対する睡眠 90 分以上の不足、HRV 80% 以下、安静時心拍 +6 以上、日中ストレス比率 +0.20 以上、対象予定の重複、対象を含む連続負荷 120 分以上かつ前後の休憩 15 分未満、または同じ系列の参加後記録 5 件以上かつ負担 80% 以上です。系列記録は学習に同意した期間内の最大 180 日。現在の自己申告だけでは AI の根拠になりません。必須・重要の欠席支援、変更不可の日程変更支援、非同期不可の非同期支援は拒否します。主催者は非同期の相談のみです。

根拠、予定内容、会議条件、履歴、同意、所有者世代、宛先を再確認し、変化した判断は破棄します。健康の測定は最大 36 時間、日中ストレスの検証は最大 3 時間、Google カレンダーは 15 分、EventKit は 60 分の鮮度を使います。再同期だけで過去の測定を新しく扱いません。`evidence-internal.schema.json` の測定時刻と検証時刻は別物で、検証時刻が不明なら null です。

OpenAI への入力は composition-v2 の別同意がある、実際に選ばれた根拠だけです。入力の `id` / `ref` は `sleep_deficit` のような根拠識別子であり、本人・予定・機器の ID ではありません。`source` と `metric_type` は測定の解釈のために残します。`source_id`、生サンプル、時刻、機器識別子、会議タイトル、参加者、メール、URL、本人の自由記述は送りません。`{{meeting}}` は応答の検証後に Worker 内で置換します。Jev に健康の実測値は送りません。

OpenAI 出力には `requested_action` と `used_evidence_refs` が必須です。JSON Schema に加え、要求 action との一致、実在する根拠 ID と本文の一対一対応を検証します。禁止語リストだけでは未測定の症状や因果関係を防げないため、本文は `compose.ts` の確認済み根拠文 1〜2 文、相談方法に一致する依頼文、補完文の順に限定します。モデルは同意された数値を根拠に表現を選び、サーバーが文ごとに完全一致を検証します。候補日時の添付文は候補のある日程変更だけです。追加・言い換え・数字・未提示の理由を含む応答は破棄し、テンプレートで補完せず空の本人記入欄へ戻します。受信者向け文面は数値を伏せた要約のみです。

## 通知・体感と学習

体感入力の policy は `feedback-v2` です。`pre` は okay / strained / muripo / skipped / later、`post` は relaxed / neutral / strained / not_attended / skipped / later。自由記述とタグは実際に参加した会議後の 3 回答だけに許可します。`not_attended`、スキップ、あとでは負担が小さかった観測として学習しません。

`idempotency_key` は同じ要求の再送用です。保存済みの訂正は新しいキーと返された `feedback_revision` を送れます。古い revision、別内容での同じキー、消去済み要求の再送、所有者世代の不一致を拒否します。通知から開く際にも現在の予定と認証済み所有者を確認します。学習の撤回・再許可で過去の不許可期間を自動的に取り込みません。

ローカル通知の初期値は予定 15 分前と終了 5 分後、前後それぞれ最大 2 件/日、22:00–08:00 は静かな時間です。以前に 2 件を超える値を保存した設定も読み出し時に 2 件へ制限します。初期は通知と学習がオフ。旧 Slack 本人確認 DM の自律送信は廃止し、古い送信待ち・再通知も配送しません。本人への事前確認は iPhone 通知で行います。Slack への自律連絡は別の versioned opt-in で許可したチャンネルへの予告のみです。本人が内容と宛先を確認して送る相談 DM は維持します。

学習は 5 件から候補、10 件から個人補正に使います。少数の記録を本人全体の負担率へ寄せ、相関する条件を独立の原因として加算しません。会議・人物が不調の原因とは断定しません。参加者単位分析や議事録本文の自動取得はこの契約に含めません。

通常の表示は暗号化した件数集計を再利用します。集計には回答単位の履歴、予定名、メモ、タグを保存しません。回答の訂正・削除、学習の撤回・再許可、所有者のデータ消去で無効化し、最古の対象回答が 180 日を過ぎる時点でも再集計します。計算中の変更は世代・学習 epoch・回答 revision で検出し、古い集計を保存・返却しません。

## 費用と運用境界

AI は管理者が期限付きで既存の予算を確認した設定がない限り停止します。UTC 日ごとの利用者 cap と全体 cap を同一トランザクションで予約します。これは要求数の上限であり、プロバイダー残高照会や料金の保証ではありません。実際の資格情報や有料リクエストは fixture の例に含みません。

内部 service binding で判断を分離し、事前警告・outbox は別の cron phase として実行します。旧本人確認 phase は処理を行いません。送信待ちは 1 件ずつの Queue 消費です。根拠の再確認では score cache を書き直さず、最新データからその場で評価します。

## 軽量な版確認

`GET /v2/state-version` は認証済み本人に `revision`、`self_revision`、`feedback_revision`、`checked_at`、`source_checks`、`next_check_seconds: 30` を返します。版は不透明な digest で、健康値や他の人の個別データを返しません。

- `revision`: 表示可能なチーム集計も含む変更。
- `self_revision`: 本人の状態・予定タイムライン、本人設定、所属や共有設定の変更。
- `feedback_revision`: 本人の回答・予定の内容・保持削除・通知や学習設定の変更。健康値や予定開始の時刻経過だけでは変えません。
- `source_checks`: 本人だけの `google / eventkit / apple / oura_sleep / oura_stress` の確認日時。値は ISO 8601 または null。測定日時とは異なります。

`If-None-Match` に前回の `ETag` を渡すと、同じ全体版なら 304 になります。200/304 の両方に `X-Butchingu-Self-Revision`、`X-Butchingu-Feedback-Revision` と、JSON 文字列の `X-Butchingu-Source-Checks` を付けます。応答は `Cache-Control: private, no-store`。304 の本文はありません。

iPhone は他のメンバーだけの変更ならチーム表示だけを更新します。本人の健康や時刻だけの変更なら感想一覧を取り直さず、端末の予定で通知を再計画します。確認日時だけの正常な再同期では本文の再取得をせず、確認日時表示だけを進めます。画面を離れると定期確認を止め、読み込みに失敗した版は受理せず再試行します。

共有資源の期限付き使用量と優先度の設定は [運用契約](../resource-budget.md) と `resource-budget-config.schema.json` を参照してください。自律警告設定は `ai_budget_configured`、AIと資源両方の `budget_configured`、数値を含まない `resource_budget_status` を返します。
