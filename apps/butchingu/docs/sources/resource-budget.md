# 共有使用量による優先度制御

`worker/src/team/resource-budget.ts` の `validateResourceBudgetConfig` が、非秘密の管理者設定 `RESOURCE_BUDGET_CONFIG_JSON` を検証します。API Worker と Jobs Worker に同じ JSON を設定します。未設定では自律 AI・第三者への自律警告は停止します。本人の入力、現在状態、送信前検証、本人が要求した相談支援はこのガードで停止しません。AI の同意・根拠・別の有料リクエスト上限は引き続き必要です。

厳密な構造は [JSON Schema](json-contracts/resource-budget-config.schema.json)、具体例は [設定例](json-contracts/examples/resource-budget-config.json) にあります。例の数字は説明用です。実際の契約上限や実使用量を表していません。例の日付は固定されているため、そのまま本番設定にしないでください。HTTP の本文と同じく、例の `value` 部分のみを JSON 化して設定します。秘密鍵、トークン、メール、アカウント ID は含めません。

```toml
# 安全な初期値。確認済み使用量がないため自律処理は停止。
RESOURCE_BUDGET_CONFIG_JSON = '{"schema_version":1,"snapshot":null}'
```

各指標は `shared_used`（観測時点の共有使用済み量）、`app_increment_since_observed`（その観測後に追加されたこのアプリの使用量）、`limit`（同じ集計範囲の上限）を指定します。使用率は `(shared_used + app_increment_since_observed) / limit`。既に共有量に含まれたこのアプリの利用を二重に足しません。ゼロ上限は利用不可として扱います。値は非負の安全な整数で、合計も安全な整数の範囲内です。

| 指標 | 単位・集計期間 |
| --- | --- |
| `d1_daily_rows_read` | 読み取り行数、UTC 0時から24時間 |
| `d1_daily_rows_written` | 書き込み行数、UTC 0時から24時間 |
| `workers_daily_requests` | リクエスト数、UTC 0時から24時間 |
| `supabase_db_bytes` | 同じ契約枠のデータベース使用容量、bytes |
| `supabase_egress_bytes` | 同じ契約枠の転送量、bytes、明示した課金期間 |

5 指標すべてが必要です。指標に対応する契約・集計範囲を管理者が確認します。特定の DB の量だけを、アカウント全体の利用枠と比較してはいけません。キャッシュ有無等で転送量の枠が異なる場合も、比較する使用量と上限の範囲を一致させます。これはプロバイダー料金の保証や請求停止機能ではありません。

`observed_at` と `expires_at` は必須で、最大有効期間は24時間です。観測時刻が未来、期限切れ、使用量の集計期間が終了、不完全・不正な設定は未確認として扱います。日次指標の期間は UTC 日付に一致し、観測時点を含む必要があります。指標の更新時は観測時点を進め、その時点で共有量に算入済みのアプリ増分をリセットします。

| 処理 | 既定の停止開始点 | スナップショット未確認時 |
| --- | --- | --- |
| `background_history` 過去データ再取得 | いずれかの指標が70%以上 | このガードでは停止しない |
| `background_recompute` 過去集計の再計算 | 80%以上 | このガードでは停止しない |
| `autonomous_ai` 自律判断・自律警告 | 90%以上 | 停止 |
| `user_input`、`current_state`、`send_validation`、`manual_assistance` | このガードでは停止しない | 許可 |

閾値は順序を保って0〜1の範囲で変更できます。100%以上は hard cap として過去処理・再集計・自律 AI を停止します。期限切れを理由に停止するのは自律処理だけです。使用量が古い場合に、現在の残量を推測したり金額の安全性を保証したりはしません。実際の無料枠到達時には、プロバイダー側の制限が優先されます。

`decideResourceBudget(rawJson, operation, nowMs?)` は純粋関数です。外部 API、DB、秘密情報へのアクセスを行いません。既存の第三者警告では判断前、プロバイダー呼び出し直前・後、送信直前に判定します。本人が確認して送る consultation は対象外です。旧 private Slack prompt は本リリースで廃止しており、過去の `automation_on` にかかわらず作成・再通知・送信をしません。会議前後の本人確認は iPhone の通知設定を使います。

利用者 API は共有量そのものを返さず、`resource_budget_status` の `available` / `snapshot_missing` / `snapshot_invalid` / `snapshot_expired` / `snapshot_future` / `snapshot_window_expired` / `reserve_reached` / `hard_cap` だけを返します。警告設定の `budget_configured` は AI と資源の両条件、`ai_budget_configured` は従来の AI 条件です。Jev 設定の `budget_configured` は本人の手動支援を止めないよう従来どおり AI 条件だけとし、自律処理には `autonomous_budget_configured` を使います。

現行の配線では、`background_history` は Oura の当日より前の再取得、`background_recompute` は同期後のスコアキャッシュ予熱を対象とします。履歴取得を抑えた場合も当日の値は更新し、削除判定を取得対象日に限定するため、保存済み基準を消しません。Google の完全取得、画面や送信前に必要な現在状態の計算、保持期限による削除は継続します。将来の任意の再集計ジョブは同じガードを利用できます。

Cloudflare の読み取り専用集計補助は [collect-cloudflare-usage.mjs](../scripts/collect-cloudflare-usage.mjs) です。Secret Brokerで許可した実行環境から `BUTCHINGU_ANALYTICS_TOKEN`（Account Analytics Readのみ）、公開識別子 `BUTCHINGU_CF_ACCOUNT_ID` と `BUTCHINGU_D1_DATABASE_ID` を渡します。CLI引数で秘密値を渡さず、資格情報ファイルも読みません。実サービスでの取得は今回未実施です。

アカウント全体のD1読み書き・Workers要求と、ブッチングDBだけのD1読み書きを分けて返します。これは[Cloudflare GraphQLのD1集計](https://developers.cloudflare.com/d1/observability/metrics-analytics/)と[Workers集計](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)による遅延した分析値であり、請求額や即時残量の保証ではありません。取得失敗・欠けた応答をゼロとして扱いません。得られた範囲と不足分を確認してから設定を作成します。

Supabase の共有 egress を含む完全な自動更新は未実装です。現時点では、期限付きの管理者確認スナップショットが運用上の前提です。Workers→iPhoneの通信量をSupabase egressに転記してはいけません。
