# グループの Slack 接続

| 論点 | 決定 |
|---|---|
| Q11 | Slack OAuth v2 で Bot を導入し、Bot トークンで `chat.postMessage` を呼ぶ。〔決定 2026-12-10 13:02、利用者、チャット〕 |
| Q22 | 接続・投稿先の変更・解除はグループの owner が行う。グループごとにワークスペースと投稿先を1つ設定する。 |

Bot のスコープは `chat:write`、`channels:read`、`groups:read`。owner は Bot が参加している公開・非公開チャンネルから投稿先を選ぶ。候補が空なら Slack でチャンネルに Bot を追加する。

API は10分間有効な state のハッシュを本人とグループに結び付ける。導入時に Bot の種別とワークスペース・Bot ユーザーの ID を照合し、state を一度だけ消費する。トークンは AES-256-GCM で暗号化し、グループ ID を追加認証データに含めて非公開の表に保存する。再導入したら投稿先を選び直す。解除すると接続と暗号文が消える。

流れA は「表示名さんは今日、会議の参加は厳しいかもしれません。」という文面だけを用意する。流れB の辞退文は本人が「送る」を押したときにだけ投稿する。タイムアウトや Slack の 5xx で送信結果が不明な場合、自動再送は行わない。

## 本人の設定作業

1. Slack アプリに上記の Bot Token Scopes を設定し、配布を有効にする。OAuth & Permissions の Redirect URLs に、利用する WEB の HTTPS Origin に `/slack/callback` を付けた URL を登録して保存する。
2. 同じ Origin を `felsmata-api` の `BUTCHINGU_WEB_ORIGINS` に含める。
3. secret-broker 経由で `felsmata-api` に `SLACK_CLIENT_ID`、`SLACK_CLIENT_SECRET`、`SLACK_TOKEN_KEY` を設定する。前の2つは Slack アプリの認証情報、最後は暗号学的乱数32バイトを Base64 にした暗号鍵。
