# グループの Slack 接続

| 論点 | 決定 |
|---|---|
| Q11 | Slack OAuth v2 で Bot を導入し、Bot トークンで `chat.postMessage` を呼ぶ。〔決定 2026-12-10 13:02、利用者、チャット〕 |
| Q22 | 接続・投稿先の変更・解除はグループの owner が行う。グループごとにワークスペースと投稿先を1つ設定する。 |

Bot のスコープは `chat:write`、`channels:read`、`groups:read`。owner は Bot が参加している公開・非公開チャンネルから投稿先を選ぶ。候補が空なら Slack でチャンネルに Bot を追加する。

API は10分間有効な state のハッシュを本人とグループに結び付ける。導入時に Bot の種別とワークスペース・Bot ユーザーの ID を `auth.test` で照合し、照合が合ったときだけ service role で接続を書き、state を一度だけ消費する。トークンは AES-256-GCM で暗号化し、グループ ID を追加認証データに含めて非公開の表に保存する。再導入したら投稿先を選び直す。

## 前提の変更: Worker が service role の鍵を持つ

〔本人の 2026-12-10 20:01 の決定〕Worker（`felsmata-api`）は `SUPABASE_SERVICE_ROLE_KEY` を持つ。DB の関数だけで済ませる案（専用ロールなど）は採らなかった。これまでの「Worker はサービスキーを持たない」という前提（`01_requirements.md` §10.5 の 6、§11.4 の b）はこの決定で変わった。適用済みの migration（`20261207000200_fm_mcp.sql`、`20261209000400_fm_mcp_oauth.sql`）の冒頭の注記は、書いた時点の前提のまま残している（適用済みなので書き換えない）。

20:01 の決定でこの鍵を使う範囲は、Slack のトークンの読み出し（`fm_group_slack_token`）・書き込み（導入。`fm_group_slack_complete`）・無効化（`fm_group_slack_disable`）の3つ。現実装では投稿先の設定（`fm_group_slack_set_channel`）も `service_role` に限っており、この拡張は本人の確認待ち。

- コードの場所: `backend/api/src/routes/group-slack.ts` の `serviceDb`。この4つの RPC を呼ぶ関数だけを返し、Db そのものは外に渡さない。`backend/api/test/service-role.test.ts` が、鍵が `env.ts` と `group-slack.ts` の外に出てこないことと、呼ぶ RPC がこの4つだけであることをソースから確かめる（文字列の検査で、鍵名を組み立てて別のファイルから読む形までは止められない）。
- 使う経路は5つ: 解除（`DELETE /v1/groups/:groupId/slack`。読み出し）、送信（`POST …/slack/messages`。読み出しと、失効を受けたときの無効化）、チャンネルの照会（`GET …/slack/channels`。読み出しと、失効を受けたときの無効化）、導入のコールバック（`POST /v1/groups/slack/complete`。書き込み）、投稿先の設定（`PUT …/slack/channel`。読み出し・投稿先の設定と、失効を受けたときの無効化）。
- 呼ぶ前に、本人の JWT で確かめる。解除・チャンネルの照会・投稿先の設定は owner か（`fm_group_role`）、送信は active なメンバーか（`fm_group_slack_send_begin`）、導入のコールバックは state が本人のもので本人が owner か（`fm_group_slack_state_group`）。
- 鍵が未設定の間、この5つの経路は本人の確認より前に 503 `slack_not_configured` を返す。
- DB では、この4つの関数は `service_role` だけが実行できる（`authenticated`・`anon` は拒否）。導入の完了と投稿先の設定は、本人の ID を引数で受け、DB でも owner かを確かめる。
- この鍵を定期のジョブに使うか（Q12 の b）は、この決定では決まっていない。

## 設計の判断: 共有 Bot の失効と、Slack で確かめた値だけを書く

- **導入の完了（`complete`）を service role だけにした。** 解除は「同じワークスペースの有効な接続がほかに残っているか」で失効を決めるので、照合していない `workspace_id` の接続が1件あるだけで、他のグループの失効が止まる。誰でもグループを作れるので、`authenticated` に開いたままだと偽の接続を作れる。API が Slack の `auth.test` で team と Bot を照合したあとにだけ書けるようにした。DB でも、state が渡された本人に結び付いていることと、本人がいまも owner であることを確かめる。
- **投稿先の設定（`set_channel`）も service role だけにした。** owner が任意のチャンネル ID と名前を書けると、共有 Bot では他のグループの非公開チャンネルにも向けられる。API が Slack の一覧（`users.conversations`）で確かめたチャンネルだけを、その一覧を読んだトークンの `revision` と一緒に渡す。`revision` が変わっていれば（その間に再導入・解除・無効化があれば）書かずに 409。
- **導入の始まり（`begin`）は `authenticated` のまま。** state を本人とグループに結び付けるだけで、接続は作らない。接続を作る `complete` が service role だけなので、`begin` を直接呼んでも偽の接続はできない。
- **ワークスペースごとに直列にした。** 有効な接続の数を変える `complete`・`disconnect`・`disable` は、`pg_advisory_xact_lock` でワークスペースのロックを取ってから判定する。2グループが同時に解除しても、ちょうど1つだけが「最後の1件」になる。
- **ロックの順序は「ワークスペース → グループの行」で、`fm_private.lock_slack` の1か所にまとめた。** `begin`・`set_channel` はワークスペースを渡さず行だけをロックする。`disconnect` は対象のワークスペースをロックの前に読み、ロックを取ってから読み直し、変わっていれば 409。`disable` は失効を受けた `revision` の接続のワークスペースをロックする。
- service role の RPC は2つから4つに増えた。追加した `complete` は導入時にトークンを書き込むため、20:01 の決定に含まれる。`set_channel` を service role に限るのは拡張（本人の確認待ち）。

## 接続の表

`fm_group_slack_connections` は、要件 §4.3 の `connector_connections` のうち provider = slack の行だけを持つ。列は `id`（uuid、一意）、`provider`（`slack` だけ）、`status`（`disabled_at` から作る `active`／`revoked`。要件 §4.3 と同じ値）、`revision`、`disabled_at` ほか。接続 ID の照合（AC-2-46）は入れていない（保留）。

メンバーにも owner にも、接続済みか・provider・ワークスペース名・投稿先の名前・照合用の `revision`・状態だけを返す。API の応答の状態は `active`／`reconnect_required`（DB の `revoked` を WEB の言葉に直したもの）。接続の `id`、ワークスペースの ID、Bot ユーザーの ID、導入した人、チャンネルの ID、無効にした時刻（`disabled_at`）は、API の応答にも PostgREST の select（列の権限）にも出さない。owner の投稿先の選択は、Slack から読んだチャンネルの一覧で行う。`revision` は導入・投稿先の変更・解除のたびに上がり、解除して再導入しても前の値には戻らない。

## 解除と共有 Bot

同じワークスペースを複数のグループがつなげる（同じ Slack アプリの Bot なので、Slack が同じトークンを返すおそれがある。実際にそう動くかは確かめていない）。解除では、そのワークスペースの最後の1件のときだけトークンを失効させる。

解除は owner だけ（停止したグループでもできる。導入・投稿先の変更・送信は停止で止まる）。

1. owner を確かめ、service role の窓口で暗号文と `revision` を読む。
2. `fm_group_slack_disconnect` に読んだ `revision` を渡す。DB はいまの接続の `revision` と一致するときだけ接続と暗号文を消す。合わなければ（その間に再導入された）消さずに 409 を返し、Slack にも何もしない。
3. DB は消したあと、同じワークスペース（`workspace_id`）の有効な接続（`disabled_at` が空）がほかのグループに残っているかを同じトランザクションで調べ、残っていなければ true を返す。無効の接続は数えない。判定はワークスペースのロックの中で行うので、同じワークスペースの解除・導入・無効化とは直列になる（上の「設計の判断」）。
4. API は true のときだけ Slack の `auth.revoke` でトークンを失効させる。

`auth.revoke` が失敗しても、復号できないときも、DB からは消して 204 を返す（復号できないときは失効させられない）。暗号文が無いときは `revision` を空（null）で渡し、接続が無ければ何も消さずに 204（導入の途中の state も消さないので、そのコールバックは通る）。暗号文の読み出しそのもの（service role の RPC）が失敗したときも、`revision` を空（null）で渡す。DB は `revision` が空なら照合せずに接続を消し、API は `auth.revoke` を呼ばずに 204 を返す（トークンが無いので失効させられない）。`revision` が空のときは 409 にならないので、読み出しのあとに再導入された接続も消える（その接続のトークンは失効させない）。トークン、Slack の応答本文、読み出しの失敗の中身はログにも応答にも出さない。

DB の判定（コミット）と `auth.revoke` の呼び出しの間に、別のグループが同じワークスペースを導入し直すと、その新しい接続のトークンが失効することがある（`auth.revoke` は DB のトランザクションの外なので、ワークスペースのロックでも防げない）。その接続は送信で `slack_reconnect_required` になり、owner の再導入で戻る。

## トークンの失効

Slack がトークンの失効（`token_revoked`・`token_expired`・`invalid_auth`・`account_inactive`・`not_authed`）を返したら、接続を無効にし（`disabled_at`）、409 `slack_reconnect_required` を返す。無効にするときは、失効を受けたトークンと一緒に読んだ `revision` を `fm_group_slack_disable` に渡し、いまの接続の `revision` と一致したときだけ無効にする（その間に再導入・投稿先の変更があった新しい接続は巻き込まない）。送信のときは、本人の記録を failed にしてから、service role の窓口で無効にする（本人の JWT で呼ぶ `fm_group_slack_send_finish` は本人の記録の結果を書くだけで、接続には触らない）。無効の間は送らない。WEB は「再接続してください」と出し、owner は再導入で戻す。Slack の 429 は `Retry-After` の秒数を応答のヘッダと本文の `retry_after` で返し、自動で待って再送はしない。

## 流れA の文面

流れA は「表示名さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。」の文面を作る（`conditionNoticeText`。AC-2-08、`01_requirements.md` §3.2.3）。根拠は次の3つ。

1. 前の決定「欠席や予定変更の連絡ではありません。会議名は入れない」を「会議の参加は厳しいかも」に変える。〔決定 2026-12-10 12:56、利用者、質問カード〕
2. 「会議の参加は厳しいかも」と、コンディションの段階（Q3 の 1、段階だけ）の両方を書く。回復の見通しは入れない。〔決定 2026-12-10 13:25、利用者、チャット〕
3. 「本人が共有を許可しています。」は入れない。一言と段階だけ。〔本人の 2026-12-10 20:01 の決定〕

受けるのは low だけで、good・steady は例外にする（AC-2-08）。段階の言葉は WEB のコンディション画面の low と同じ。会議名、回復の見込み、軸、数値は入れない。表示名の Slack 記法は無害にする。本人が選んだときに軸を添える形は、本人の答えを待つので入れていない。自動投稿は Jev の判定を待つので、どこからも呼び出していない。

## 流れB の送信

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
