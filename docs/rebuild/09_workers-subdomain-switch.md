# workers.dev サブドメインの切り替え手順

作成: 2026-12-10。改訂: 2026-12-10、samwise の監査（2c59ff8、要修正）と再監査（77d22eb、軽微のみ）の指摘を反映。

> ラベル: 〔決定〕本人が明言 ／ 〔観測〕リポジトリや資料から確認した事実 ／ 〔未決〕本人の判断が要る ／ 〔案〕この文書の提案で、確定ではない ／ 〔AI の整理〕整理した側の読み取りで、本人の確認が要る ／ 〔未確認〕確かめていない事実

## 前提

本人の 2026-12-10 の発言（JST）:
- 09:31「Cloudflare が kaduno-kento-lp って僕の本名なの早めに直したい。felsmata にできん？」
- 09:33「iOS のいま作成中の felsmata-platform のアプリのやつはすべて変えてほしい。旧アプリの修正はしなくても OK」
- 09:34「独自ドメインもってないし、取るつもりない」

〔決定〕本名の入った URL を早めに直したい（09:31）。独自ドメインは持っておらず、取るつもりもない（09:34）。felsmata-platform の iOS の URL はすべて変える（09:33）。

〔AI の整理〕09:33 で本人が話したのは iOS のことだけ。WEB と API の URL も新しいものにそろえるのは、この文書の読み取り。

本人の許可（決定ではない）: 旧アプリ（FELSMATA-app、butchingu）は修正しなくてよい（09:33「旧アプリの修正はしなくても OK」）。

〔案〕Cloudflare アカウントの workers.dev サブドメインを `kento-kaduno-lp` から `felsmata` に変える。本人の要望と「独自ドメインは使わない」から推定した方式で、**方式そのものについて本人の明示の OK を待っている**。

- 新 WEB: `https://butchingu-web.felsmata.workers.dev`
- 新 API: `https://felsmata-api.felsmata.workers.dev`

〔観測〕サブドメインを変えると、アカウント内の全 Worker の URL が一度に変わる。Cloudflare の公式ドキュメント（workers.dev）には、旧 URL から新しい URL への転送があるとは書かれていない。第三者の記事（2026-09）では、旧 URL は転送なしで使えなくなるとされている。

〔未決〕旧アプリの Worker 2つ（`felsmata-worker`、`butchingu-team-staging`）の URL も同時に変わる。旧アプリは直さないので、旧 URL を使う配布済みの旧ビルドや、Slack などの連携はつながらなくなる。上の本人の言葉はコードを修正しなくてよいという許可で、**つながらなくなることへの了承は本人の明示の OK を待っている**。

〔未確認〕`felsmata` が空いているか。2026-12-10 に Claude in Chrome で確かめようとしたが、ダッシュボードのログイン画面で止まった。同日の DNS 照会では `felsmata.workers.dev` は NXDOMAIN（使われていない名前と同じ結果）だったが、取れることの証明にはならない。空きを確かめても、名前は押さえられない。変えるときに取られることがある。

## 切り替え対象

〔観測〕旧 URL を含む追跡ファイルは次の4件（行番号はこのブランチのもの）。

| ファイル・行 | 用途 | この PR での扱い |
|---|---|---|
| `backend/api/wrangler.toml:14` | `BUTCHINGU_WEB_ORIGINS`。API が CORS で許す WEB オリジン | 新旧両方をカンマ区切りで許す |
| `apps/butchingu/web/public/_headers:2` | CSP の `connect-src`。WEB からの接続先を絞る | 新 API を足す。旧 API は切り替えが済むまで残す |
| `apps/butchingu/docs/sources/team-mvp.md:64,70` | 旧チーム用 Worker の URL | 凍結資料なので直さない |
| `apps/felsmata/docs/sources/engineering/felsmata-architecture.md:192` | 旧個人用 Worker の URL | 凍結資料なので直さない |

〔観測〕Git 管理外の設定と外部サービス。

| 設定・対象 | 切り替え時の扱い |
|---|---|
| iOS の `apps/felsmata/ios/Config/App.xcconfig` | `FELSMATA_API_URL` を新 API にする。xcconfig では `https:/$()/felsmata-api.felsmata.workers.dev` と書く |
| WEB ビルド用の `VITE_API_BASE_URL` | ビルド時に JS に焼き込まれる。新 API を指定してビルドし直す |
| Supabase Auth の Redirect URLs | サブドメインを変えて名前が確定したあと（手順 7）に新 WEB を足す。旧 WEB は手順 12 まで残す |
| Supabase Auth の Site URL | 最後（手順 12）に新 WEB にする |
| Google OAuth | 戻り先は Supabase の `/auth/v1/callback`。Google 側は変えない |
| Notion インテグレーションの Redirect URI | `https://felsmata-api.felsmata.workers.dev/oauth/notion/callback`。API はリクエスト URL からこの URI を組み立てる |
| 外部 AI（Dots / Muse / Glockbot）の MCP 接続先 | 使っていれば `https://felsmata-api.felsmata.workers.dev/mcp` にする |
| 旧 Worker の `felsmata-worker`、`butchingu-team-staging` | URL は同時に変わる。旧アプリのコードは直さない（上の〔未決〕） |

## 切り替え当日 〔案〕

〔AI の整理〕止まるのは手順 4（サブドメインの変更）から。iOS は手順 6 の入れ直しまで、WEB は手順 8 のデプロイまで API につながらない。WEB のログインは、手順 7 で Redirect URLs に新 WEB を足すまで通らない。API 自体は新 URL で動く見込みだが、証明書の反映が遅れることがある。止まる分数は分かっていない。

事前に効くのは API の CORS だけ（手順 3 の API デプロイで新旧両方の WEB オリジンを許す）。CSP は WEB の静的アセットに入っているので、効くのは手順 8 の WEB のデプロイから。

**事前（旧 URL はまだ使える）**

1. **本人の OK が要る**。次の3つを本人に確かめる。
   - 本人が Cloudflare ダッシュボードの Workers & Pages → Your subdomain → Change で、`felsmata` が空いているかを見る（確定はしない）。空きを見ても名前は押さえられない。
   - 上の〔案〕（方式）と〔未決〕（旧アプリがつながらなくなること）に OK をもらう。
   - 旧ビルド（旧アプリと、felsmata-platform の iOS の入れ直す前のビルド）を使っている人が残っていないか、または分からないかを聞く。残っている、または分からない場合に続けるかも聞く。
   - **打ち切り**: `felsmata` が空いていない、または OK が出なければ、ここで止める。この PR はマージせずに閉じる（新オリジンは本番に入らない）。別の名前にするなら、名前を決めてからこの PR の URL を書き換える。
2. **本人の OK が要る**。この PR をマージする（手順 1 が済んでから）。
3. **本人の OK が要る**。`backend/api` を [08_release.md](08_release.md) の「2. Worker のデプロイ」に従ってデプロイする。マイグレーションの確認、デプロイ前に戻し先の Version ID を控えること、dry-run、デプロイ後の確認も含む。これで CORS が新旧両方の WEB オリジンを許す。`butchingu-web` の現行の Version ID も、ここで控える。

**切り替え**

4. **本人の OK が要る**。本人がダッシュボードでサブドメインを `felsmata` に変える。この時点で旧 URL は使えなくなる。
   - **名前を取れなかったとき**: 手順 1 のあとで他の人に取られた場合、ここで変更が失敗する。そのときは止めて、下の「新しい URL を外す」に進む。
5. `https://felsmata-api.felsmata.workers.dev/health` が HTTP 200 を返すまで待つ。返れば、名前が取れたことが確かめられる。
6. 〔案〕**本人の OK が要る**。iOS を、`App.xcconfig` の `FELSMATA_API_URL` を新 API にして、本人の端末に Xcode から直接入れ直す。旧 URL に認証つきのリクエストが送られ続ける時間を短くするため、WEB の作業より先にする。手順 5 で新しい API が応えているので、ここで入れ直して確かめられる。TestFlight は [02_open-questions.md](02_open-questions.md) の 6 が決まるまで止まっている（[08_release.md](08_release.md) の 3）ので、ここでは使わない。API URL はビルド時に `Info.plist` に入るので、入れ直す前のビルドは旧 API を向いたまま。
   - 確かめる: 入れ直した iOS から API を呼べる。
7. **本人の OK が要る**。名前が確定したあと（手順 5）で、本人が Supabase の Redirect URLs に新 WEB（`https://butchingu-web.felsmata.workers.dev/**`）を足す。旧 WEB は残す。Site URL はまだ変えない。
8. **本人の OK が要る**。`VITE_API_BASE_URL` を新 API にして WEB をビルドし（事前にビルドしておいてもよい）、`dist/_headers` の `connect-src` に新 API があることを確かめてから、`butchingu-web` にデプロイする。ここから CSP が新 API を許す。
9. 確かめる: 新 WEB でログインし、ログイン後に新 WEB に戻る。グループとタスクを読める（CORS）。
10. **本人の OK が要る**。Notion や外部 AI を使っていれば、Redirect URI と MCP 接続先を新 API にする。
    - 確かめる: Notion を使っていれば、新しい戻り先で認可が済む。外部 AI を使っていれば、新しい接続先で MCP が応える。

**あとで**

11. 手順 6・9・10 の確認が済み、本人が「サブドメインは戻さない」と決めたら次へ進む。
12. **本人の OK が要る**。本人が Supabase の Site URL を新 WEB にし、Redirect URLs から旧 WEB を消す。後続 PR で、CORS の旧 WEB オリジンと CSP の旧 API を消す。

## 戻し方 〔案〕

本人の OK が要る。サブドメインを戻すのと WEB の版を戻すのは、続けて行う。

1. 手順 8 のあとなら、先にサブドメインを `kento-kaduno-lp` に戻し、**すぐ続けて** `butchingu-web` を手順 3 で控えた Version ID に戻す（`wrangler rollback`）。新しい WEB は新 API を焼き込んでいるので、サブドメインだけ戻すと旧 URL の WEB が新 API（もう無い）を呼ぶ。手順 9 の前なら、サブドメインを戻すだけでよい。
2. 旧 URL で `/health` が 200 になることを確かめる。
3. 〔案〕iOS に新しい API を入れたあとなら、旧 API を向くビルドを Xcode から入れ直す。Notion と外部 AI は旧の接続先に戻す。
4. 下の「新しい URL を外す」を行う。
5. 手順 6・9 の確認を旧 URL で行う。

## 新しい URL を外す（名前を取れなかったとき、戻したとき）〔案〕

持っていない名前の新しい URL が、API の CORS と Supabase の Redirect URLs に残らないようにする。

- **Supabase の Redirect URLs**: **本人の OK が要る**。新 WEB を足してあれば（手順 7 のあと）、本人が消す。手順 7 の前なら足していないので、何もしない。
- **API の CORS**: **本人の OK が要る**。`backend/api/wrangler.toml` の `BUTCHINGU_WEB_ORIGINS` から新 WEB のオリジンを外す PR（この PR の revert）を出し、[08_release.md](08_release.md) の「2. Worker のデプロイ」に従って API を再デプロイする。CORS の設定はデプロイで反映されるので、PR だけでは外れない。
- **WEB の CSP**: 新しい WEB を出したまま戻した場合は、戻し方の手順 1 で WEB の版を戻すと、CSP も旧のものに戻る。

## 旧名を他人に取られるリスク

〔未確認〕旧名 `kento-kaduno-lp` は、手放したあとに他の人が取れるかどうか。

〔未決〕取られるおそれを受け入れて切り替えるか。取られた場合:
- 戻せなくなる。
- 入れ直す前の iOS のビルドや、旧アプリの配布済みビルドが、旧 URL（他人の Worker）に認証つきのリクエスト（Supabase のアクセストークンつき）を送り続けるおそれがある。

対策は手順に入れてある。手順 1 で旧ビルドを使っている人が残っていないかを確かめ、手順 6 で iOS をサブドメインの変更後すぐ（WEB の作業より先）に入れ直す。
