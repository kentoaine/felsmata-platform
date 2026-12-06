# FELSMATA とブッチングの調整 API v1.1

FELSMATA-app `50baff9` と共有する契約の版は `1.1`。HTTP の接頭辞は `/v1/`、署名の接頭辞は `v1=` を使う。[リクエスト・応答・イベントの共通見本](../worker/test/fixtures/felsmata-contract-v1.json)

## 本人による連携の管理

ブッチングのユーザー認証が必要な `GET /v1/integrations/felsmata` は `{"enabled":false}` または `{"enabled":true}` を返す。初期状態は無効。`PUT` に同じ形式の JSON を送ると、有効化・撤回の結果を 200 と `{enabled}` で返す。サーバーは本人のセッションと `bt_ecosystem_accounts` から発行元と Supabase Auth UUID を特定する。本人の対応が未登録の場合、有効化は 409 を返す。

`bt_felsmata_links` はブッチング利用者ごとに同意と撤回日時を保持する。ブリッジでは発行元・UUID が現在の対応と一致し、`revoked_at IS NULL` であることを確かめる。未連携・撤回済みの UUID と他人の調整には 404 `not_found` を返す。撤回後も既存の下書きは保持する。利用者データの消去・アカウント削除ではリンクも消去する。PostgreSQL では本人用の固定操作を `authenticated` に限定し、RLS で本人の行だけを読み書きできる。

## サーバー間の経路

| ブッチングの経路 | 応答 |
|---|---|
| `POST /v1/felsmata/adjustments` | 201。調整 ID、版、状態、下書きの文面、有効期限 |
| `GET /v1/felsmata/adjustments/{id}?userId={uuid}` | 200。`status, version, kind, expiresAt, userId, sentAt, failure` の7項目。未送信の `sentAt` と失敗のない `failure` は null |
| `POST /v1/felsmata/adjustments/{id}/approve` | 202 と `{"status":"sending"}`。最終結果は状態取得またはイベントで確認 |
| `POST /v1/felsmata/adjustments/{id}/cancel` | 本文は `userId, version`。取消済みへの再取消も 200 と `{"status":"cancelled"}`。sending・sent・failed・expired は 409 `version_conflict` |

日時にはタイムゾーンを含め、予定・変更案の終了は開始より後にする。`event.calendarId` と `event.eventId` は Google Calendar の識別子。いずれも空白以外を含む最大 1024 文字の文字列とし、制御文字は使用できない。

承認本文は `userId, version, etag, approvedText, approvalId, approvedAt` の6項目。本人が確認した文面をそのまま保存する。`credentials` を含め、未知の項目がある要求は 422。送信元にはブッチングが管理する本人の接続を使う。この版では送信元が未設定のため、202 の応答記録と同じトランザクションで `failed` と `adjustment.failed` を記録する。

## 署名・鍵の更新・冪等性

`X-Felsmata-Timestamp` は Unix 秒で許容差は前後 300 秒。`X-Felsmata-Signature` は、次の `message` に対する HMAC-SHA256 の小文字 hex に `v1=` を付けた値。

```text
bodyHash = hex(SHA-256(bodyBytes))
message = timestamp + "." + uppercase(method) + "." + pathAndQuery + "." + bodyHash + "." + idempotencyKey
```

`pathAndQuery` は実際の pathname と search を順序・エスケープごと含める。本文は送信時の UTF-8 バイト列（POST 上限 16 KiB）。GET で本文と `Idempotency-Key` がない場合は空バイト列をハッシュし、署名対象の末尾に `.` を残す。送受信の組み立ては `signature.ts` の `signingMessages()` に集約する。

| ブッチングから見た用途 | 鍵 | 鍵 ID |
|---|---|---|
| 受信の現行鍵（必須） | `BUTCHINGU_BRIDGE_KEY` | `BUTCHINGU_BRIDGE_KEY_ID` |
| 受信の旧鍵（更新期間のみ、組で設定） | `BUTCHINGU_BRIDGE_PREVIOUS_KEY` | `BUTCHINGU_BRIDGE_PREVIOUS_KEY_ID` |
| 送信の現行鍵（必須） | `FELSMATA_BRIDGE_KEY` | `FELSMATA_BRIDGE_KEY_ID` |

送信は現行鍵 ID を `X-Felsmata-Key-Id` に指定する。受信はこの ID に対応する鍵で検証し、ID の欠落・未知 ID・署名不一致は 401。旧形式の署名や送信後の冪等キーヘッダー書き換えも 401。必須の鍵・ID の欠落、不完全な旧鍵設定、方向間の鍵の共用は 503。`FELSMATA_BASE_URL` は HTTPS オリジンを指定し、リダイレクトは終了扱い。

各 POST に UUID の `Idempotency-Key` を指定する。作成は `requestId`、承認は `approvalId` と一致させ、取消には専用 UUID を発行する。署名が正しくてもキーの欠落・本文の ID との不一致は 422。同じ操作の再送は経路・キー・本文バイト列を保って署名し直す。初回の応答を再現し、別内容へのキー再利用は 409。応答記録の保持期間は7日。

## 状態とイベント配信

承認時は `draft → approved → sending` と進む。送信元未設定時は状態の `failure.code` とイベントの `data.code` の両方に `sender_not_configured` を返す。共通の失敗コードは `sender_not_configured, event_changed, destination_unavailable, upstream_failed, expired` の5種類。未承認の下書きは作成48時間後または予定開始の早い方で期限切れとなり、状態取得または cron が `adjustment.expired` を登録する。

API Worker の cron は専用の非公開 Jobs 処理を呼ぶ。接続先が設定されていれば毎分、未設定時も毎時期限を確認する。Jobs はイベント UUID を冪等キーとして `POST /v1/butching/events` に送り、204 で配信済みにする。各送信直前に同意と UUID・発行元を再照合し、その時点で撤回済みなら未配信イベントを終了する。

| 配信結果 | 再送 |
|---|---|
| 429 | `Retry-After` の秒数または HTTP 日付まで待つ。欠落・不正時は1秒、次に2秒。初送を含む3試行目の 429 で終了 |
| 5xx・タイムアウト・ネットワーク失敗 | 1分から最大60分の指数バックオフ。作成から最長24時間 |
| その他の 4xx（409・422 を含む） | 再送を終了 |

エラー応答の `retryable` は 429 と 5xx で true、それ以外は false。負荷照会は `GET /v1/butching/capacity?userId={uuid}` を使う。負荷共有は FELSMATA 側で別途同意を管理し、403 は `consent_required` として扱う。

## ローカル検証と staging 適用時の順序

1. 共通見本との一致、Worker の型と契約テスト、PostgreSQL の役割・RLS を確認する。`node scripts/generate-runtime-schema.mjs` で D1 からスキーマを生成し、SQL 捕捉後に `node scripts/build-runtime-operations.mjs` で固定操作と追加 migration を再生成する。既存397操作の digest は固定している。[ローカルの検証手順](../supabase/README.md#local-validation)
2. staging では対象リリース・DB・API/Jobs Worker を特定し、両 Worker を maintenance にする。D1 は `0028_felsmata_bridge.sql`、PostgreSQL は `20261205000000_butchingu_felsmata_bridge.sql` を既存履歴の次に適用する。PostgreSQL は既存 registry の digest を照合し、スキーマ・RLS・固定操作・新 digest を一緒に確定する。
3. 方向別の鍵と必須 ID、staging 用 HTTPS オリジンを設定し、両 Worker を同じリリースに更新する。readiness と registry digest を確認してから Jobs、API の順に maintenance を解除する。
4. staging 専用アカウントで同意前 404、有効化、作成・再送、承認後の失敗コード、FELSMATA の 204、撤回後 404 を照合する。本人向け同意 UI と Google・Slack 等への実送信器は別途実装する。
