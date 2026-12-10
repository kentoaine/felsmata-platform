# グループの Slack 接続

| 論点 | 決定 |
|---|---|
| Q11 | Slack OAuth v2 で Bot を導入し、Bot トークンで `chat.postMessage` を呼ぶ。〔決定 2026-12-10 13:02、利用者、チャット〕 |
| Q22 | 接続・投稿先の変更・解除はグループの owner が行う。グループごとにワークスペースと投稿先を1つ設定する。 |

Bot のスコープは `chat:write`、`channels:read`、`groups:read`。owner は Bot が参加している公開・非公開チャンネルから投稿先を選ぶ。候補が空なら Slack でチャンネルに Bot を追加する。

API は10分間有効な state のハッシュを本人とグループに結び付ける。導入時に Bot の種別とワークスペース・Bot ユーザーの ID を照合し、state を一度だけ消費する。トークンは AES-256-GCM で暗号化し、グループ ID を追加認証データに含めて非公開の表に保存する。再導入したら投稿先を選び直す。

暗号文を取り出す関数 `fm_group_slack_token` と、接続を無効にする関数 `fm_group_slack_disable` は `service_role` だけが実行できる（`authenticated`・`anon` は拒否。メンバーが PostgREST から他のメンバーの Slack 連携を止められないようにする）。API は Worker の secret `SUPABASE_SERVICE_ROLE_KEY` で作った別の窓口をこの2つの関数にだけ使い、ほかの経路では使わない。呼ぶ前に、本人の JWT で owner か active なメンバーかを確かめる。鍵が未設定の間、送信・解除・チャンネルの照会は 503 `slack_not_configured` を返す。

メンバーにも owner にも、接続済みか・provider・ワークスペース名・投稿先の名前・照合用の `revision`・状態（`active`／`reconnect_required`）だけを返す。ワークスペースの ID、Bot ユーザーの ID、導入した人、チャンネルの ID は、API の応答にも PostgREST の select（列の権限）にも出さない。owner の投稿先の選択は、Slack から読んだチャンネルの一覧で行う。`revision` は導入・投稿先の変更・解除のたびに上がり、解除して再導入しても前の値には戻らない。

解除は owner だけ（停止したグループでもできる。導入・投稿先の変更・送信は停止で止まる）。owner を確かめ、暗号文を取り出し、DB の接続と暗号文を消してから、Slack の `auth.revoke` でトークンを失効させる。`auth.revoke` が失敗しても、暗号文を取り出せない・復号できないときも、DB からは消して 204 を返す。トークンと Slack の応答本文はログに出さない。

Slack がトークンの失効（`token_revoked`・`token_expired`・`invalid_auth`・`account_inactive`・`not_authed`）を返したら、接続を無効にし（`disabled_at`）、409 `slack_reconnect_required` を返す。無効にするときは、失効を受けたトークンと一緒に読んだ `revision` を `fm_group_slack_disable` に渡し、いまの接続の `revision` と一致したときだけ無効にする（その間に再導入・投稿先の変更があった新しい接続は巻き込まない）。送信のときは、本人の記録を failed にしてから、service role の窓口で無効にする（本人の JWT で呼ぶ `fm_group_slack_send_finish` は本人の記録の結果を書くだけで、接続には触らない）。無効の間は送らない。WEB は「再接続してください」と出し、owner は再導入で戻す。Slack の 429 は `Retry-After` の秒数を応答のヘッダと本文の `retry_after` で返し、自動で待って再送はしない。

流れA は「表示名さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。」の文面を作る（`conditionNoticeText`。AC-2-08、2026-12-10 13:25 の決定）。受けるのは low だけで、good・steady は例外にする。段階の言葉は WEB のコンディション画面の low と同じ。会議名、回復の見込み、軸、数値は入れない。表示名の Slack 記法は無害にする。本人が選んだときに軸を添える形は、本人の答えを待つので入れていない。自動投稿は Jev の判定を待つので、どこからも呼び出していない。

流れB の辞退文は本人が「送る」を押したときにだけ投稿する（`POST /v1/groups/:groupId/slack/messages`。グループの active なメンバーが送れる。所属外と停止中のグループは送れない）。

- 要求は `sendId`（送信操作の ID、uuid）、画面が見ていた接続の `revision`、本文（1〜2000 文字）だけ。余分な項目は拒む。文面の版は、無理ぽAI の下書きがまだ無いので入れていない。
- 回数は本人ごとに `GROUP_LIMITER`（キー `slack-send:<userId>`）で制限し、上限なら DB と Slack に渡す前に 429。
- 接続・投稿先・`revision` がいまの値と1つでも合わなければ送らず、409 `slack_destination_changed` といまの投稿先（チャンネル名と `revision`）を返す。同じ `sendId` の2回目以降は送らず、1回目の結果を返す（送信中なら 409 `slack_send_in_progress`）。`sendId` は送る前に本人の記録に一意の行として書く。
- 本文の前に「表示名 さんからの連絡（ブッチングから送信）」を付ける。表示名は本人の `fm_profiles.display_name` を本人の JWT で読み、空なら「メンバー」。表示名と本文は `&` `<` `>` を実体参照にして、`<!channel>`・`<!here>`・`<@U…>`・`<url|文字>` を無害にする（`mrkdwn: false` も付ける）。
- 記録（`fm_muripo_sends`）は「いつ・`sendId`・provider・結果（sending／sent／rejected_changed／failed／unknown）」だけで、本人だけが読める。本文・宛名・グループは持たない。
- タイムアウトや Slack の 5xx で送信結果が不明な場合は unknown を記録し、自動再送は行わない。Slack の失敗は固定のコードだけを返し、トークン・本文・Slack の応答本文を応答・ログに出さない。

## 本人の設定作業

秘密の値はここに書かない。

1. 本番の Supabase に `backend/supabase/migrations/20261210001000_fm_group_slack.sql` を適用する（API より先）。
2. Slack アプリに上記の Bot Token Scopes を設定し、配布を有効にする。OAuth & Permissions の Redirect URLs に `https://butchingu-web.kento-kaduno-lp.workers.dev/slack/callback` を登録して保存する。
3. 同じ Origin が `felsmata-api` の `BUTCHINGU_WEB_ORIGINS` に入っていることを確かめる（`backend/api/wrangler.toml` に設定済み）。
4. secret-broker 経由で `felsmata-api` に `SLACK_CLIENT_ID`、`SLACK_CLIENT_SECRET`、`SLACK_TOKEN_KEY`、`SUPABASE_SERVICE_ROLE_KEY` を設定する。最初の2つは Slack アプリの認証情報、3つ目は暗号学的乱数32バイトを Base64 にした暗号鍵、4つ目は本番の Supabase の service role の鍵（`wrangler.toml` には書かない）。未設定の間、Slack の API は 503 `slack_not_configured` を返す。
5. API、WEB の順にデプロイする。
