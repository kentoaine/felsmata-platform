# 朝の一括手順（2026-12-07）

作成: 2026-12-07 未明。最初の利用者が朝に承認と入力をまとめて済ませるための手順。終わった行は消してよい。

ターミナルで次を実行すると、番号つきのメニューが出る。上から順に進める。ただし MCP 接続を本番に出すときは、下の「MCP 接続を本番に出す順番」に従う。

```bash
~/felsmata-platform/scripts/morning.sh
```

## 先にやること（1 分）

- [ ] secret-broker の審査用 LLM（127.0.0.1:8000）を起動する。夜のあいだ止まっていて、鍵を使う操作がすべて BLOCKED になった。起動していれば、下の手順 2・4・6 はエージェントに「続けて」と言えば broker 経由で代行できる。起動しないなら、下の手順どおり自分で入力する。

## 手順

| 番号 | やること | 入力するもの | 終わりの目印 |
|---|---|---|---|
| 1 | Worker `felsmata-api` をデプロイ | なし（Enter だけ） | `https://felsmata-api.〜.workers.dev` が表示される |
| 2 | Worker に値を入れる | 下の表の 8 個を、聞かれた順に貼る | 各行に `Success! Uploaded secret` |
| 3 | 本番 Supabase にテーブルを作る | なし。SQL は自動でクリップボードに入り、SQL Editor が開く。Cmd+V → Run を 2 回 | Table Editor に `fm_profiles` `fm_tasks` `fm_calls` |
| 4 | ElevenLabs に通話エージェントを作る | ElevenLabs の API キーを 1 回貼る。開いた画面で声とモデルを選んで保存 | エージェントの画面が開く |
| 5 | アプリの接続先を合わせる | 手順 1 の URL を貼る | `{"ok":true}` と表示される |
| 6 | TestFlight に上げる | なし | 「〜を「FELSMATA 本人テスト」に配った。」と出る（Apple の処理待ちで数分かかる） |

### 手順 2 で貼る値

| 名前 | どこにあるか | 開くページ |
|---|---|---|
| `SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys の publishable（旧 anon） | <https://supabase.com/dashboard/project/yxqccwkucrmpemuzsghv/settings/api-keys> |
| `OPENAI_API_KEY` | OpenAI の API keys。旧 Worker と同じでよい | <https://platform.openai.com/api-keys> |
| `ELEVENLABS_API_KEY` | ElevenLabs → API Keys | <https://elevenlabs.io/app/settings/api-keys> |
| `APNS_KEY_ID` | Apple Developer → Keys の Key ID（10 桁） | <https://developer.apple.com/account/resources/authkeys/list> |
| `OURA_CLIENT_ID` | Oura の開発者ページのアプリ | <https://cloud.ouraring.com/oauth/applications> |
| `OURA_CLIENT_SECRET` | 同上 | 同上 |
| `NOTION_CLIENT_ID` | Notion の公開インテグレーションの OAuth Client ID（下の「Notion の取り込み」） | <https://www.notion.so/profile/integrations> |
| `NOTION_CLIENT_SECRET` | 同上の OAuth Client Secret | 同上 |
| `APNS_PRIVATE_KEY` | 手元の `AuthKey_XXXX.p8`。パスを聞かれるので Finder からドラッグ | — |

MCP 認可用の Worker secret `OAUTH_CODE_HMAC_KEY` は手順 2 の一覧に無い。Worker をデプロイする前に、`backend/api` で `npx wrangler secret put OAUTH_CODE_HMAC_KEY` を実行して入れる（値は `openssl rand -base64 32` などで作った 32 文字以上のランダムな文字列）。未設定、または 32 文字未満だと、同意画面の「許可する」が 500 で止まる。

MCP 接続を本番に出す順番（番号はメニューの番号。メニューの並びとは違う）:

1. 手順 3 で migration を当てる
2. `OAUTH_CODE_HMAC_KEY` を入れる（上の段落）
3. 手順 1 で Worker をデプロイする
4. Cloudflare の Workers Logs で `event: oauth_request` の行が出て、URL や IP が出ていないことを確かめる

Oura を使わないなら `OURA_*` は空のまま Enter で飛ばせる（設定画面の Oura 連携だけが動かない）。`NOTION_*` も同じで、空なら取り込み画面の Notion ボタンが押せないままになる。

### Notion の取り込み（公開インテグレーション）

1. <https://www.notion.so/profile/integrations> で新しいインテグレーションを作り、種類を Public にする。会社名・Web サイト・プライバシーポリシーなどの入力を求められたら、LP の URL を使う（画面の項目は確かめていない）。
2. Redirect URI に `https://felsmata-api.〜.workers.dev/oauth/notion/callback` を入れる（手順 1 で出た URL の後ろに `/oauth/notion/callback`）。
3. Capabilities は「コンテンツを読み取る」だけにする。
4. 出てきた OAuth Client ID と Client Secret を、手順 2 で `NOTION_CLIENT_ID` `NOTION_CLIENT_SECRET` として入れる（あとから入れるときは `scripts/morning.sh 2`）。
5. 手順 3 で `20261209000400_fm_mcp_oauth.sql` まで流す。

アプリでは 設定 → タスクの取り込み → Notion を押すと Notion の画面が開く。Google アカウントで Notion にログインし、取り込みたいデータベースを選んで許可する。戻ると、選んだデータベースが並ぶ。

### 手順 4 のあと、エージェントの画面で確かめること

- Voice: 好きな声を選ぶ。日本語で話せる声にする。
- LLM: 応答の速いモデルを選ぶ。スクリプトはモデルを指定していない（ElevenLabs の既定のまま）。
- Tools に `note_item` がある。
- First message が `{{opening_line}}` になっている。

スクリプトが API のエラーで止まったら、同じ内容を画面で作れる。System prompt は [../../backend/agent/system-prompt.md](../../backend/agent/system-prompt.md) を貼る。Client tool は `note_item`（`group`: task / plan / memory、`title`: 文字列）。できた Agent ID は `backend/api/wrangler.toml` の `ELEVENLABS_AGENT_ID` に書き、デプロイし直す。

秘密ではない `APNS_TEAM_ID`・`OPENAI_MODEL`・`ELEVENLABS_AGENT_ID` は `wrangler.toml` の `[vars]` にある。

### 手順 6 の前に、Apple 側で 1 回だけ

- [ ] Xcode を開き、Settings → Accounts でチーム `VNKR8Z6NX4` にサインインしていること。
- [ ] 新しい Bundle ID が 2 つ増える（`com.felsmata.app.liveactivity`、`com.felsmata.app.watchkitapp`）。自動署名が作るので操作は要らないが、失敗したら <https://developer.apple.com/account/resources/identifiers/list> で確かめる。
- [ ] 旧アプリの拡張（`com.felsmata.app.focusmonitor` など）は今回のビルドに入っていない。

## 実機で確かめる順番（TestFlight が届いたら）

1. サインイン（Apple か Google）→ 最初の聞き取り → ホームが出る。
2. ヘルスケアとカレンダーを許可 → コンディションに数字が出る。
3. タスクを 1 つ足す → ホームの「いまやる」に出る → 「25分 取り組む」→ ロック画面にタイマーが出る。
4. ホームのキャラクターをタップ → 通話がつながる → 話す → 終了後の確認画面に拾ったものが出る → 反映。
5. 設定 → 電話の時刻を 2 分後にする → アプリを閉じて待つ → 着信が鳴る。
6. Apple Watch でアプリを開く → 録音 → iPhone の Inbox に入る。

## 承認を待っているもの

- [ ] PR のマージ（ブランチ `feat/felsmata-app`。push と PR の作成までは済ませた）。
- [ ] 旧テーブルと旧 Worker の削除（[07_deletion-candidates.md](07_deletion-candidates.md)。この資料は一覧だけで、何も消していない）。
- [ ] Family Controls の配布権限の申請（SNS 制限を TestFlight 版で使うため）。<https://developer.apple.com/contact/request/family-controls-distribution> から `com.felsmata.app` で申請する。通るまで、SNS 制限は Xcode から入れた開発版でだけ動く。
- [ ] Dots / Muse / Glockbot への接続。アプリの 設定 → エージェント で鍵を作り、相手側の MCP の設定に `https://felsmata-api.〜.workers.dev/mcp` とその鍵を入れる。相手側の設定画面は確かめていない。

## 正直に書いておくこと

- 本番のバックエンドにつないだ動作は、まだ 1 回も確かめていない。確かめたのは、バックエンドの単体テスト 15 件、手元の PostgreSQL での RLS の検査、アプリの単体テスト 21 件、シミュレータでのサンプルデータの画面（ホーム・コンディション・タスク・通話の待ち受け）。通話・着信・Watch・Live Activity・取り込み・Oura は実機で未確認。
- ElevenLabs のエージェント作成スクリプトは、公開ドキュメントの項目名に合わせて書いたが、実行していない。ツール作成の API の場所（`/v1/convai/tools`）と日本語の指定（`ja`）はドキュメントで確かめきれていない。
- Watch からの通話は、iPhone で動いている通話を Watch から始める・切る・ミュートする形。音声は iPhone か AirPods を通る。通話の SDK が watchOS に対応していないため。
- Google カレンダーは、iPhone の「設定 → カレンダー → アカウント」に Google を足してあれば読める。Google の API に直接はつないでいない。
- 着信のタイミングの学習は、出た・出なかったの記録が 3 回たまった時間帯と場所から効きはじめる。位置は約 100 m に丸めて端末の中にだけ置く。
- 記憶の検索は端末の中の文の埋め込み（日本語のモデルが端末にないときは文字の並びの近さ）で動く。
