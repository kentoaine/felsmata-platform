# グループの Slack 接続

| 論点 | 決定 |
|---|---|
| Q11 | Slack OAuth v2 で Bot を導入し、Bot トークンで `chat.postMessage` を呼ぶ。〔決定 2026-12-10 13:02、利用者、チャット〕 |
| Q22 | 接続・投稿先の変更・解除はグループの owner が行う。グループごとにワークスペースと投稿先を1つ設定する。 |

Bot のスコープは `chat:write`、`channels:read`、`groups:read`。owner は Bot が参加している公開・非公開チャンネルから投稿先を選ぶ。候補が空なら Slack でチャンネルに Bot を追加する。

API は10分間有効な state のハッシュを本人とグループに結び付ける。導入時に Bot の種別とワークスペース・Bot ユーザーの ID を照合し、state を一度だけ消費する。トークンは AES-256-GCM で暗号化し、グループ ID を追加認証データに含めて非公開の表に保存する。再導入したら投稿先を選び直す。解除すると接続と暗号文が消える。

流れA は「表示名さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。」のように、参加の一言とコンディションの段階だけの文面を作る（`conditionNoticeText`）。段階の言葉は WEB のコンディション画面と同じ（good＝余裕あり、steady＝いつもどおり、low＝余裕は少なめ）。会議名、回復の見込み、軸、数値は入れない。本人が選んだときに軸を添える形は、本人の答えを待つので入れていない。自動投稿は Jev の判定を待つので、どこからも呼び出していない。

流れB の辞退文は本人が「送る」を押したときにだけ投稿する（`POST /v1/groups/:groupId/slack/messages`。グループの active なメンバーが送れる）。未接続、投稿先が未設定、本文が 1〜2000 文字の文字列でないときは送らない。タイムアウトや Slack の 5xx で送信結果が不明な場合、自動再送は行わない。Slack の失敗は `slack_request_failed`・`slack_delivery_unknown` だけを返し、トークンと Slack の応答本文を応答・ログに出さない。

## 本人の設定作業

秘密の値はここに書かない。

1. 本番の Supabase に `backend/supabase/migrations/20261210001000_fm_group_slack.sql` を適用する（API より先）。
2. Slack アプリに上記の Bot Token Scopes を設定し、配布を有効にする。OAuth & Permissions の Redirect URLs に `https://butchingu-web.kento-kaduno-lp.workers.dev/slack/callback` を登録して保存する。
3. 同じ Origin が `felsmata-api` の `BUTCHINGU_WEB_ORIGINS` に入っていることを確かめる（`backend/api/wrangler.toml` に設定済み）。
4. secret-broker 経由で `felsmata-api` に `SLACK_CLIENT_ID`、`SLACK_CLIENT_SECRET`、`SLACK_TOKEN_KEY` を設定する。前の2つは Slack アプリの認証情報、最後は暗号学的乱数32バイトを Base64 にした暗号鍵。未設定の間、Slack の API は 503 `slack_not_configured` を返す。
5. API、WEB の順にデプロイする。
