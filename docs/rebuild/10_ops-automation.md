# バックエンドの自動デプロイと鍵の初回設定

対象の変更を含む PR を `main` にマージすると、GitHub Actions が使い捨て PostgreSQL で検証し、Supabase DB → FELSMATA API Worker → ブッチング WEB Worker の順で本番を更新する。Mac は初回の鍵登録・同期とローテーションに使う。日常の自動デプロイ中は Mac とローカル LLM を停止できる。

## 鍵と審査の境界

- [鍵カタログ](../../ops/secrets/catalog.json) に Worker 用14種、デプロイ専用3種、Keychain 保管用の予備プロバイダー鍵5種（Sarashina / Jev / Slack 署名 / Gemini / Claude）、WEB 公開変数3種を定義する。Mac の Keychain サービスは `com.felsmata.ops-broker`。DB 接続文字列は psql、Cloudflare 認証情報は認証を伴う Wrangler、ElevenLabs の鍵は同期スクリプトの標準入力に渡る。
- エージェントが CLI に渡せるのは定義済みの操作名と引数だけ。審査先は loopback に限定し、リダイレクトを拒否する。審査対象は操作、対象、Git SHA、鍵名、未適用 SQL または更新内容。審査拒否、通信・形式エラー、30秒のタイムアウトでは対象操作を停止する。
- この境界は CLI を通る操作に適用される。同じ macOS アカウントの任意コードを隔離する機能はない。運用には、本人が内容を確認したチェックアウト、依存パッケージ、ローカル LLM を使う。
- `~/.local/state/felsmata-ops/audit.jsonl` に、許可・終了時刻、操作、Git SHA、要求した鍵名、判定理由、終了コード、取得できた Version ID を記録する。ディレクトリは `0700`、ファイルは `0600`。子プロセスの診断、CLI の結果、監査の文字列は既知の値・エンコード表現・トークン形式をマスクする。
- `FELSMATA_KEYCHAIN_SERVICE` と `FELSMATA_OPS_LOG_DIR` で保存先を切り替えられる。WEB の `VITE_*` は公開される。ビルドに使う Supabase 鍵は publishable または従来の anon 鍵に限る。

GitHub の `production` Environment に同期するのは Cloudflare 認証2種、DB 接続 URL、Supabase publishable 鍵の4種。OpenAI、ElevenLabs、APNs、OAuth、Slack、service_role を含む Worker 用の実行時鍵は、Mac から Cloudflare の `felsmata-api` に直接送る。ローカル LLM に送るのは鍵名と審査対象のメタデータ・変更内容で、鍵の値はクラウド LLM にも送信しない。

## 初回に本人が行う設定

1. Node.js 22、npm、PostgreSQL の `psql`・`initdb`・`pg_ctl`、macOS の `security`、`/opt/homebrew/bin/llama-server` とローカル GGUF モデルを用意する。API と WEB の各ディレクトリで `npm ci` を実行し、各ワークスペースの Wrangler を使える状態にする。
2. 次の順で、本人のターミナルから Keychain に登録する。`vault setup` が未登録項目の取得元を表示する。通常の値は非表示で入力し、APNs 秘密鍵はファイルパスを入力する。任意機能を使わないときは `s`、既存の署名・暗号化鍵を入力するときは `m`、新規環境で生成するときは `g` を選ぶ。形式エラーは再入力できる。中断後は同じコマンドで未登録項目から再開できる。個別の `vault set` と `vault generate` は登録済みの値を上書きするため、鍵の更新時に使う。

   ```sh
   node ops/cli.mjs catalog check
   node ops/cli.mjs vault setup
   # 手元の一時 .env ファイル（リポジトリ外）から登録済みカタログ鍵を一括取り込みする場合（取り込み後は一時ファイルを削除）
   # node ops/cli.mjs vault import-env /path/to/local.env
   node ops/cli.mjs vault status
   ```

   | Keychain の鍵名 | 登録条件 | 取得元 |
   |---|---|---|
   | `CLOUDFLARE_API_TOKEN` | 必須 | 対象アカウントで両 Worker をデプロイ・更新できるトークン。[Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens) |
   | `CLOUDFLARE_ACCOUNT_ID` | 必須 | 対象アカウントの Account ID。[Cloudflare Dashboard](https://dash.cloudflare.com/) |
   | `SUPABASE_DB_URL` | 必須 | 対象プロジェクトの Connect 画面から、DB パスワードを設定した接続 URI。IPv4 の Actions runner では Session pooler を選ぶ。[Supabase の接続方式](https://supabase.com/docs/guides/database/connecting-to-postgres) |
   | `SUPABASE_PUBLISHABLE_KEY` | 必須 | Project Settings → API Keys の publishable または既存の anon 鍵。WEB にも配信される。[Supabase Dashboard](https://supabase.com/dashboard) |
   | `OPENAI_API_KEY` | 必須 | 対象プロジェクトの API key。[OpenAI Platform](https://platform.openai.com/api-keys) |
   | `ELEVENLABS_API_KEY` | 必須 | Developers → API Keys。[ElevenLabs](https://elevenlabs.io/app/developers/api-keys) |
   | `APNS_KEY_ID`、`APNS_PRIVATE_KEY` | 必須 | Keys に表示される Key ID と、取得時に保管した `AuthKey_<KeyID>.p8` のパス。[Apple Developer Keys](https://developer.apple.com/account/resources/authkeys/list) |
   | `OAUTH_CODE_HMAC_KEY` | 必須 | 既存環境を管理する本人の保管先。新規環境なら `vault setup` で生成 |
   | `OURA_CLIENT_ID`、`OURA_CLIENT_SECRET` | Oura 連携時 | 対象 OAuth アプリの Client ID と Client Secret。[Oura Applications](https://cloud.ouraring.com/oauth/applications) |
   | `NOTION_CLIENT_ID`、`NOTION_CLIENT_SECRET` | Notion 連携時 | 対象 integration の OAuth client ID と secret。[Notion integrations](https://www.notion.so/my-integrations) |
   | `SLACK_CLIENT_ID`、`SLACK_CLIENT_SECRET` | Slack 連携時 | 対象 App の Basic Information → App Credentials。[Slack API](https://api.slack.com/apps) |
   | `SLACK_TOKEN_KEY` | Slack 連携時 | 既存環境を管理する本人の保管先（32バイトの Base64）。新規環境なら `vault setup` で生成 |
   | `SUPABASE_SERVICE_ROLE_KEY` | Slack 連携時 | Project Settings → API Keys の service_role。[Supabase Dashboard](https://supabase.com/dashboard) |
   | `SARASHINA_API_KEY` | 任意（Keychain 保管） | Sarashina（ブッチング相談文生成）の API キー |
   | `TYPESAFE_API_KEY` | 任意（Keychain 保管） | Jev（ブッチング会議参加判定・Typesafe）の API キー |
   | `SLACK_SIGNING_SECRET` | 任意（Keychain 保管） | Slack API → Your Apps → Basic Information の Signing Secret |
   | `GEMINI_API_KEY` | 任意（Keychain 保管） | Google AI Studio の Gemini API キー |
   | `ANTHROPIC_API_KEY` | 任意（Keychain 保管） | Anthropic Console の Claude API キー |

3. GitHub の対象リポジトリ `kentoaine/felsmata-platform` で、初回マージの前に次を設定する。

   - Settings → Environments → New environment で `production` を作成する。Deployment branches and tags は **Selected branches and tags** を選び、Branch パターン `main` だけを追加する。
   - Settings → Rules → Rulesets または Branches で `main` を保護する。PR・レビュー承認・`Ops checks` の `test` 成功をマージ条件にして、直接 push・force push を制限する。
   - Mac に GitHub CLI を用意し、`gh auth login` と `gh auth status` で上記リポジトリの Environment secrets を更新できるアカウントを確認する。同期は CLI の認証設定を使う。

4. ローカル LLM を起動する。次のコマンドは現在のログインセッションに launchd ジョブを登録する。`stop` で解除できる。ログイン時の常駐を選ぶ場合は、停止中に `render-plist` の出力を `~/Library/LaunchAgents/com.felsmata.llm-guard.plist` に保存する。既定の審査先は `http://127.0.0.1:8000/v1/chat/completions`、モデル名は `local-guard`。変更には `FELSMATA_LLM_URL` と `FELSMATA_LLM_MODEL` を使う。

   ```sh
   export FELSMATA_LLM_MODEL_PATH="/path/to/model.gguf"
   ops/llm/manage.sh start
   ops/llm/manage.sh status
   ops/llm/manage.sh health
   ```

5. DB はセッションを保持できる直接接続またはセッションプーラーを指定する。パスワード中の予約文字は URL エンコードする。`db:migrate-plan` は読み取り専用。既存 DB では、適用記録やスキーマと照合して**連続して適用済みと確認した最終版**だけを `--through` に指定する。新規 DB は baseline を省く。[Supabase の接続方式](https://supabase.com/docs/guides/database/connecting-to-postgres)

   ```sh
   node ops/cli.mjs run db:migrate-plan
   printf '既適用と確認した最終版（14桁）: '
   read -r through_version
   node ops/cli.mjs run db:migrate-baseline --through "$through_version"
   ```

   baseline は対象 SQL を実行せず、そのファイルの SHA-256 を `fm_private.schema_migrations` に記録する。apply はローカル DB テストを通した後に advisory lock を取得し、各ファイルの変更と履歴を同じトランザクションで確定する。審査後に差分や履歴が変わったら再計画する。適用済みファイルの変更・欠落はエラーになる。

6. Worker へ同期し、続いて GitHub Environment へ4鍵を同期する。`--allow-partial` は未登録の任意鍵を省く。GitHub 同期は4鍵すべてを先に検証し、1鍵ずつ上書きする。途中失敗時は原因を解消して同じコマンドを再実行する。

   ```sh
   node ops/cli.mjs run secrets:sync-worker --allow-partial
   node ops/cli.mjs run secrets:sync-github
   node ops/cli.mjs run secrets:status
   ```

   `local` は Keychain の登録有無、`remote` と `remoteMissing` は Worker の鍵名と同期漏れ、`githubRemote` と `githubRemoteMissing` は GitHub Environment の鍵名と不足鍵を示す。両方の不足一覧が空で、`githubRemote` が上表の先頭4鍵だけであることを確認する。一覧取得失敗時は `githubRemote: null` と診断が出る。値の一致はサービスから読み戻せない。既定の同期先を変更する場合は `FELSMATA_GITHUB_REPO` と `FELSMATA_GITHUB_ENV` を設定し、審査に出る宛先を確認する。

## 日常の更新

対象パス（DB migrations、API、rhythm、ブッチング WEB、ops）の変更が `main` に入ると [Deploy backend](../../.github/workflows/deploy-backend.yml) が起動する。手動実行は Actions → Deploy backend → Run workflow で `main` と `all` / `db` / `api` / `web` を選ぶ。PR は [Ops checks](../../.github/workflows/ops-check.yml) で追跡ファイル・全 SQL・テストを検査する。

本番ワークフローの `verify` は鍵を使わずにカタログ・漏洩検査・ops テスト・RLS テストを実行する。成功後、`deploy` の最終ステップだけが4鍵を受け取る。公開 Actions ログに出るコマンドへ値を直書きしない。ランナーは4鍵を環境から回収し、値と DB パスワードの各表現をマスク登録してから、必要な子プロセスへ個別に渡す。GitHub への同期では各値を `gh` の標準入力に渡す。

Mac から同じ構成を個別審査して更新する場合は `node ops/cli.mjs run deploy:backend` を使う。

カタログ照合 → DB の差分確認・必要時の適用 → API → WEB の順で進む。`--without-web` で API までに限定できる。API は型・lint・テスト・dry-run の後にデプロイし、`GET /health` の成功と未認証 `POST /v1/calls` の拒否を確認する。WEB はビルド後の接続先 CSP と配信 HTML・CSP を確認する。

スモークに失敗した Worker は、現行版を再確認して前の Version ID に戻し、復旧後にもスモークを実行する。初回で旧版がない場合や、現行版が別のデプロイに変わった場合は停止する。復旧に成功してもコマンドは失敗を返し、後続ステップを止める。完了済みの DB 変更や別の Worker は個別に履歴を確認する。

個別操作には `db:migrate-apply`、`worker:deploy-api`、`worker:deploy-web` を使う。WEB 単独の API 接続先は `https://felsmata-api.felsmata.workers.dev`、一括更新時は直前に取得した API URL を使う。`agent:sync-elevenlabs` は Wrangler の公開設定にある既存エージェントの認証と記録設定を更新し、`--with-prompt` を付けると指示文とツール定義も同期する。
