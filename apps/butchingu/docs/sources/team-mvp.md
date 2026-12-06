# チームMVP：実装と運用

2026-10-15に承認されたSwiftUI＋Cloudflare統一計画を実装する。チームMVP v2から、SupabaseをD1/R2へ変更、Oura直接連携とGoogleサーバー同期を初回対象へ追加、Slack内の自動加入を複数チームへの招待制へ変更した。

2026-10-22更新: エコシステム共通基盤として、FELSTUNINGと同じSupabaseプロジェクトのAuthをSlackログインへ追加する方針に変更。既存チームデータはD1を継続し、全DBの移行と健康データの相互共有は今回含めない。詳しくは[連携更新記録](auth-slack-team-2026-10-22.md)。

## 境界

`worker/src/index.ts` → `team/index.ts` が実行入口。ユーザー、認証ID、セッション、Slackインストール、チーム、所属、招待、本人データをD1で分離する。全ての`/v1`業務APIはBearerセッションを検証し、現在の所属と本人同意を再確認する。D1へのアクセスはWorkerだけを通す。

Appleのnonce／JWT検証、SlackのOIDCログイン、Botインストールは独立した処理。メール一致でアカウントを結合しない。アクセストークン15分、更新トークン30日・一度だけ利用し、Keychainに保存する。DBは更新トークンのハッシュだけを保存する。外部接続トークンは用途と所有者に束縛したAES-GCM暗号文として保存する。

共有はチーム所属ごと。新規所属は非公開で、新規共有の初期選択は非公開で、既存共有の編集では現在の設定を表示する。本人が確認して初めて変更する。HealthKit SDNNとOura RMSSD、安静時心拍と睡眠中最低心拍を別系列として扱う。基準値は当日を除く直近7日の最低3日。生サンプル、健康値、認証値、相談本文を運用ログに書かない。

削除は最初にユーザーのデータ世代を進め、進行中のOAuth・同期・送信がデータを再生成しないようにする。アカウント削除で最後の管理者がいなくなるチームはアーカイブし、他メンバーの本人データは残す。SlackワークスペースのBot資格情報は個人の所有物として削除しない。

## 外部設定

実行環境ごとに独立したWorker、D1、R2、KV、Queuesとdead-letter queueを作る。Worker名は `butchingu-team-staging` / `butchingu-team-production`、DB・バケット・Queueも同じ環境名を付ける。

写真アップロードを後回しにする環境はR2なしで配布できる。公開設定の生成時に `--without-avatars` を指定すると、`AVATARS` bindingを外し、`AVATAR_UPLOAD_ENABLED="false"` にする。写真以外のアバターを利用し、写真アップロードのUIとAPIは提供しない。写真を有効にする際は専用R2バケットを作成し、同フラグなしで設定を再生成して配布する。

| 登録先 | 設定 |
|---|---|
| Apple | Bundle ID `jp.felsmata.butchingu`、Sign in with Apple、HealthKit/background delivery |
| Slack OIDC | `APP_ORIGIN/auth/slack/callback`、`openid profile email` |
| Slack Bot | `APP_ORIGIN/slack/oauth/callback`。Public Distributionを有効化、利用先の管理者が承認 |
| Slack Interactivity | `APP_ORIGIN/slack/interactions` |
| Slack Events | `APP_ORIGIN/slack/events`。`app_uninstalled` / `tokens_revoked` |
| Oura | 専用クライアント、`APP_ORIGIN/connect/oura/callback`、`daily stress` |
| Google | `APP_ORIGIN/connect/google/callback`、calendarlist.readonly / events.readonly、offline access |

Slack Bot権限は `chat:write, im:write, users:read, users:read.email, channels:read, groups:read`。投稿先チャンネルへBotを追加する。メッセージ履歴の読み取り権限は不要。アプリ運営者向けのmanifestは `node scripts/slack-manifest.mjs https://WORKER-ORIGIN` で生成する。一般利用者はアプリ内の「Slackに追加」から承認すればよく、Bot tokenを入力しない。導入後、Event Subscriptionsが実際にVerifiedになることを確認する。 ボットのアイコンには、FELSMATAアプリの公式キャラクターの顔を使用する。Slackアプリ設定の「Basic Information」→「Display Information」のアイコン欄には [配信用PNG](../ios/Butchingu/Assets.xcassets/BotAvatar.imageset/BotAvatar.png) をアップロードできる。Workerは同じ画像を `/bot-avatar.png` で配信する。

manifestの`features.bot_user.display_name`は半角小文字`a-z`・数字・`-`・`_`・`.`のみ、最大80文字という[公式制約](https://docs.slack.dev/reference/app-manifest/#features)に合わせて`butchingu`にする。アプリ表示名の`display_information.name`とは別項目。staging専用manifestはアプリ名`Butchingu Staging`、Bot名`butchingu-staging`を使う。生成後は`node scripts/check-slack-manifest.mjs .artifacts/slack-staging-manifest.json https://WORKER-ORIGIN`で名前・権限・イベント・callbackを確認する。このローカルチェックはSlack側のmanifest検証やRequest URLのVerifiedを代替しない。

2026-10-22以降は回転型・非回転型のBot tokenを両方扱う。回転型は期限前に排他更新し、失効した更新トークンは再接続を案内する。SlackアプリのRotation設定自体は今回変更しない。[Slack manifest仕様](https://docs.slack.dev/reference/app-manifest/)

Worker秘密値: `SESSION_SIGNING_KEY`, `TOKEN_ENCRYPTION_KEY`（各32バイトのhex）、`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OURA_CLIENT_ID`, `OURA_CLIENT_SECRET`。許可されたSecret Brokerのローカル経路で登録し、アプリ・Git・チャットへ渡さない。

WorkerのHTTPS originを確定してからcallbackを登録し、iOSの`BUTCHINGU_API_URL`を設定する。既存FELSTUNINGのユーザー用トークン・client secretをコピーしない。移植元のOura設計、スコープ正規化、optional callback scope、更新競合制御をWorkers用に適応している。

## 配布手順

1. 専用リソースを作成後、`node scripts/environment-config.mjs staging https://WORKER-ORIGIN D1-UUID KV-ID [ACCOUNT-ID] [--without-avatars] > worker/wrangler.staging.toml` で公開設定を生成する。角括弧の引数は任意で、括弧自体は入力しない。本番は`production`へ変更する。IDは公開設定であり秘密値ではない。R2なしの配布では`--without-avatars`を付ける。`node scripts/check-deployment.mjs worker/wrangler.staging.toml` でローカル用の値・環境を共有するリソース名が残っていないことを確認する。
2. `worker/team-migrations`を専用D1へ適用する。旧`worker/migrations`や旧DBには適用しない。リリース前にD1の復元手段を確認する。
3. 設定先Workerに秘密値を登録し、`npx wrangler deploy --config worker/wrangler.staging.toml --dry-run`で確認後、同じ設定先へ配布する。Cronは5分ごと、Googleは5分、Ouraは1時間の同期間隔とする。
4. 配布直後に `node scripts/smoke-deployment.mjs https://WORKER-ORIGIN` を実行する。引数は末尾の `/`・パス・queryを含まないHTTPS originのみ。鍵・Cookieなしで `/health`、トップページ、プライバシー、利用条件、未認証の `/v1/me`、未知routeのstatus・本文の定数・security/cacheヘッダーを確認する。出力はチェック名・結果とHTTP status・所要時間のみで、全成功は終了コード0、失敗は1。各リクエストは10秒、本文は64 KiBを上限とし、リダイレクトは追跡しない。この確認はDB・OAuth・実データ連携の受け入れ確認を代替しない。
5. 実API・OAuth・データを検証環境で確認してから本番へ配布する。失敗時は旧Workerバージョンへ戻し、スキーマを破壊的に巻き戻さない。
6. iOSを署名・archiveし、TestFlightへアップロードする。Appleの処理完了、グループ割当、端末へのインストールは別々に確認する。

## 運用と性能測定

環境別設定は`OBSERVABILITY_ENABLED=true`にし、登録済みAPIルート名・HTTPメソッド・結果コード・所要時間だけを構造化ログへ出す。IDを含む実URL、query、ヘッダー、本文は出力しない。自動invocationログは無効にし、callback内の認証codeが記録されるのを避ける。アカウント削除の途中失敗はセッションを失効したままCronで再実行する。

実アカウントの短命アクセストークンをSecret Broker経由で`BUTCHINGU_ACCESS_TOKEN`に注入し、`node scripts/measure-api.mjs https://WORKER-ORIGIN 40`で`/v1/me/today`の成功率とp95を計測する。レスポンスの健康値・トークンを表示しない。確認DMの到達は、実ワークスペースで判定時刻とSlack受信時刻を比較し10秒以内を確認する。Worker内で再計算した時刻を元データの更新時刻として扱わない。

## 実環境の受け入れ記録

ローカル検証（2026-10-15）: Worker 124件、旧Web回帰11件、iOS単体19件＋UI1件が成功。Worker/Swiftの共通スコアfixtureは一致し、型検査・Worker dry-run build・iPhone Simulatorビルドも成功。本番依存パッケージの`npm audit --omit=dev`は既知の脆弱性0件。これらは以下の実環境項目の代替ではない。

2026-10-17: 写真アップロードの機能フラグを含むWorkerローカルテスト126件が成功。本人の承認を受けたSecret Broker経由でCloudflareへ認証し、staging専用のD1・KV・2つのQueues（outboxとdead-letter）を作成した。専用D1へ`0001_identity.sql`・`0002_data.sql`・`0003_slack.sql`を適用し、リモートの`foreign_key_check`は違反なし。本人が写真を後回しにすることを選択したためR2は作成せず、`AVATAR_UPLOAD_ENABLED="false"`とR2 bindingなしで配布した。

[staging Worker](https://butchingu-team-staging.kento-kaduno-lp.workers.dev)を配布済み。初回配布時のデプロイversionは`eb3eb8f4-4ff5-4b94-bbee-f090560841d0`。Cron `*/5 * * * *`、outboxのproducer／consumer、dead-letter queueを設定した。実際の予定同期・DM送信の成功はまだ確認していない。

同日の公開スモークテストは6項目すべて成功した。`/health`・`/`・`/privacy`・`/terms`はHTTP 200、未認証`/v1/me`は401、未知routeは404。本文の契約定数、content-type、`nosniff`、`no-referrer`、`no-store`、キャッシュ済み応答とSet-Cookieの不在を確認した。鍵・Cookieは送信せず、本文を出力していない。所要時間は各1回の観測で152〜807 msであり、認証済みAPIのp95やDB・OAuth・端末連携の検証を示すものではない。

同日の秘密値初期設定は、処理内容を明示したSecret Brokerのローカル審査と本人確認を通過して成功した。既存キーの確認後、`SESSION_SIGNING_KEY`と`TOKEN_ENCRYPTION_KEY`を各32バイトで新規生成し、メモリと標準入力だけを通してstaging Workerへ登録した。事前検証・登録前一覧・一括登録・登録後一覧・存在確認はいずれも終了コード0。値をチャット・ログ・ファイルへ出していない。続くSecret Broker経由の`POST /v1/auth/apple/challenge`はHTTP 200で、challenge IDとnonceが各64桁hex、`Cache-Control: no-store`であることを確認した。これは認証チャレンジの生成とD1書き込みの確認であり、Apple認証完了やセッション発行の実証ではない。

同日の`node scripts/probe-rejections.mjs https://butchingu-team-staging.kento-kaduno-lp.workers.dev`は、偽Bearerを付けた`/v1/me`が`PASS_HTTP_401`（589 ms）、偽Slack署名を付けた`/slack/interactions`と`/slack/events`が`BLOCKED_HTTP_503`（180 ms／147 ms）となり、終了コードは2だった。Slack Signing Secretが未設定のため閉じていることを確認した結果であり、Slack署名の検証成功や不一致時の401を確認したものではない。既知の偽値と動作を含まないSlack本文だけを送り、実資格情報・Cookieは使わず、出力はチェック名・status・所要時間に限定した。

外部サービスの専用アプリ作成は次の状態まで進んだ。これはブッチングへの接続完了を示さない。

| サービス | 確認済みの状態 | 残る確認 |
|---|---|---|
| Slack | `Butchingu Staging`（App ID `A0C9U9XEQTF`）を作成し、開発者ウィザードから`FELSMATA`へインストール済み。Workerへの3資格情報登録を確認し、Events URLがVerifiedになって保存済み | アプリ内「Slackに追加」からのOAuthとD1インストール記録、実DM・相談・返答 |
| Oura | 専用`Butchingu Staging`クライアントをDaily＋Stressで作成し、Client ID／SecretのWorker登録と登録後確認が成功 | 本人のOAuth同意と同期 |
| Google | 専用`Butchingu`プロジェクト、Testing同意画面、Webクライアント`Butchingu Staging Worker`を作成。読み取り専用2スコープと本人テスター1名を保存し、Calendar API有効を確認。Client ID／SecretのWorker登録と登録後確認が成功 | 本人のOAuth同意、選択カレンダーの読み取り同期 |

Googleの資格情報は、公式ダウンロードJSONのproject IDと戻り先1件を検証し、Secret Broker内のメモリとWrangler標準入力で登録した。登録前一覧・一括登録・登録後一覧・存在確認はすべて終了コード0。Oura Secretも同様に登録・存在確認後に処理が使用したclipboardを消去した。公開識別子であるOura Client IDは、clipboardを使わず専用スクリプトから登録・存在確認した。秘密値の内容は表示していない。

SlackのClient Secretコピー経由の登録は、ローカル自動審査で拒否されたため使用しなかった。本人が`scripts/register-slack-keychain.py`から公式Secret Broker CLIの非表示入力で2項目をKeychainへ登録し、2026-10-17に登録名と送信先`api.cloudflare.com`を確認した。Secret Brokerがmode 0600で作成した一時JSONを、ローカル審査・macOS確認を経て専用ラッパーから登録。`SLACK_CLIENT_ID`・`SLACK_CLIENT_SECRET`・`SLACK_SIGNING_SECRET`の登録前一覧・一括登録・登録後一覧・存在確認はすべて終了コード0。一時JSONは登録後にSecret Broker経由で削除した。値はチャットやログへ表示していない。

登録後の公開拒否テストは偽Bearer・偽Slack interactions署名・偽Slack events署名の3件すべて`PASS_HTTP_401`（564／188／175 ms）。さらにSlack管理画面から署名付きURL検証を再実行し、Request URLの`Verified`表示と設定保存を確認した。証跡は`.artifacts/screenshots/slack-events-verified.jpg`。これは実Slack→Workerの署名付きchallenge応答の証拠であり、ユーザーログイン、D1インストール記録、メッセージ送信の成功を示すものではない。Slack manifestの6 Bot scopes・2 events・2 callbacks・token rotation無効は作成後に確認済み。

Ouraの新しい認可URLへの修正は関連テスト43件・型検査・dry-runが成功。最初の更新デプロイはローカル審査で拒否されたため、公式API宛先を固定し、dotenv読み込み・ログ・テレメトリを抑制、子プロセス出力を外へ出さないラッパーを準備した。ラッパー全文をSecret Brokerの再審査へ提示し、本人のmacOS確認を経て`wrangler_deploy_exit_zero`を確認した。更新後の公開スモーク6件も成功（200×4、401、404、147〜573 ms）。更新版のversion IDは未取得で、上記UUIDは初回配布のみを指す。本人OAuthを経たOura同期の実証はまだない。

2026-10-17: iOS `0.2.0 (2)`をInternalBeta構成で署名・IPA作成し、Appleの検証・アップロードが成功した。初回検証のHealthKit説明文不足（90683）は、読み取り専用であることを明記した説明文を追加して解消した。App Store Connect（App ID `6810713976`、build ID `a52445d2-7e14-4fb4-a981-a4062574b2dd`）の画面を再読み取りし、「テスト準備完了」から本人向け内部グループ「ブッチング 本人テスト」への割当後に「テスト中」となったことを確認した。グループは1人・1ビルド、本人は「招待済み」。証跡は`.artifacts/screenshots/butchingu-testflight-invited.jpg`。処理完了とグループ割当の確認は管理画面によるもので、アップロード後のAPI再照合や端末インストールの実証ではない。

配布後のPRレビューでは、iOSのバックグラウンドタスク登録を起動処理へ移し、Googleとの重複除外設定を維持する修正を追加した。これらは配信済み`0.2.0 (2)`には含まれない。次回TestFlight配布は未使用のbuild番号で行う。

同日のPR前検証では、Worker 166件、旧Web 11件、iOS単体25件＋UI1件が成功した。型検査・Worker dry-run・共有fixture一致・差分チェックも成功。招待受諾と削除の競合、導入者削除後のSlack再接続権限を修正し、回帰テストを追加した。

本人からTestFlight `0.2.0 (2)` の実機起動と、Google・Oura・Slackで認証画面から戻った後に「連携を完了できませんでした。設定と権限を確認してください。」となる報告があった。これはWorker callbackの`status=error`に対応する。Secret Broker経由の実DB集計では本人の有効セッションとSlack認証IDを確認したが、3連携の保存済み接続は0件だった。原因を断定せず、state・session・token交換・権限・暗号化・保存を固定コードで区別する診断をstagingに配布した。ログへURL・認証code・token・ユーザーID・生のproviderエラーを出さない。iOS側の詳細案内と、接続成功後の画面更新失敗を区別する変更は次回配布から有効になる。

再試行時のGoogle診断は`token_exchange / oauth_provider_unavailable`だった。実workerdで、3連携共通の`redirect: 'error'`がRequest生成時にTypeErrorになることを資格情報なしで再現した。`fetchWithoutRedirect`で`manual`を使い、3xxを明示的に拒否する方式へ変更。Google・Ouraのtoken交換とデータ取得、Slack Bot導入・API・OIDC token交換に適用した。実workerdで200/400と5種類の3xxを検証する7ケースを追加し、修正版のstaging配布・公開スモーク6件が成功した。インストール済み`0.2.0 (2)`から再試行できるサーバー修正で、本人の再接続成功は別途確認する。

修正版の再試行後、本人から「Ouraだけデータを取得できない」との報告を取得した。Secret Broker経由のD1集計でもGoogle接続1件（保存済み・connected）とSlackインストール1件（active）を確認した。Ouraは接続保存0件で、固定診断コードは`token_exchange / oauth_invalid_client`。専用アプリの公開Client IDは登録スクリプトと一致している。Googleの予定内容・Slackの実DMまでを確認した結果ではない。

Ouraは専用アプリの現在のClient Secretを、`scripts/repair-oura-staging-secret.mjs`の全文を提示したSecret Broker審査後にstagingの既存キーへ更新した。ブラウザ操作用clipboardとmacOS clipboardの相違で最初の2回は内容検証で停止し、リモートは変更しなかった。macOS経路から同じ専用アプリのSecretをコピーした後、更新・登録名の再確認・clipboard消去がすべて終了コード0。秘密値は表示・保存せず、OAuthの再試行結果を別に確認する。

Apple認証、Oura接続、実機のHealthKit・EventKitの値の照合は未確認で、以下の受け入れ項目は継続する。

- [ ] Apple／Slack新規ログイン・紐付け・ログアウト・再認証が実機で成功
- [ ] 同じSlack内の2チームと3人以上で招待・退出・権限・チーム別共有が成立
- [ ] Ouraとヘルスケアの測定値・測定時刻を元アプリと比較
- [x] 本人の再試行とD1集計でGoogle接続保存・Slack Botインストールを確認
- [ ] iPhoneを閉じた状態でGoogleの変更が同期され、確認DMが到達
- [x] Slack署名付きURL検証でEvents URLがVerifiedとなり、設定保存を確認
- [ ] 相談の編集本文、返答者制限、結果通知を実ワークスペースで確認
- [ ] 共有撤回・接続解除・クラウドデータ削除・アカウント削除を実アカウントで確認
- [ ] `/v1/me/today` p95 500ms以内、判定後DM10秒以内を検証環境で測定
- [x] TestFlight `0.2.0 (2)` の処理完了・本人グループへの割当・テスター招待を確認
- [x] 本人からTestFlight `0.2.0 (2)` の実機起動報告を取得
- [ ] 追加修正を含む次回TestFlight配布と実機インストール・起動を確認

これらの項目はローカルテストで代替しない。資格情報や実機が未設定なら未完了として記録する。
