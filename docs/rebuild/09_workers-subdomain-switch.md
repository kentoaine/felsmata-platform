# workers.dev サブドメインの切り替え手順

〔決定〕利用者の 2026-12-10 09:31〜09:34 JST の発言に基づき、Cloudflare アカウントのサブドメインを `kento-kaduno-lp` から `felsmata` に変える。独自ドメインは使わず、felsmata-platform の iOS・WEB・API を新 URL にそろえる。この PR は切り替え準備までとする。

- 新 WEB は `https://butchingu-web.felsmata.workers.dev`
- 新 API は `https://felsmata-api.felsmata.workers.dev`

〔観測〕サブドメインを変えると、アカウント内の全 Worker の URL が一度に変わる。Cloudflare の公式ドキュメント（workers.dev）には、旧 URL から新しい URL への転送があるとは書かれていない。第三者の記事（2026-09）では、旧 URL は転送なしで使えなくなるとされている。

〔決定〕利用者は「旧アプリの修正はしなくてもOK」と了承した。旧 Worker の URL も変わるため、旧 URL を使う配布済みビルドや Slack などの連携は接続できなくなる。

〔未決〕`felsmata` の空きは未確認。2026-12-10 の Claude in Chrome での確認はダッシュボードのログイン画面で止まった。同日の DNS 照会で `felsmata.workers.dev` は未使用の名前と同じ NXDOMAIN を返したが、取得できるかはダッシュボードで確認する。

## 切り替え対象

〔観測〕変更前から旧 URL を含む追跡ファイルは次の4件。行番号は変更後のもの。

| ファイル・行 | 用途 | この PR での扱い |
|---|---|---|
| `backend/api/wrangler.toml:14` | `BUTCHINGU_WEB_ORIGINS` は API が CORS で許可する WEB オリジン | 新旧両方をカンマ区切りで許可 |
| `apps/butchingu/web/public/_headers:2` | CSP の `connect-src` は WEB からの接続先を制限 | 新 API を追加。旧 API の許可は切り替え完了まで |
| `apps/butchingu/docs/sources/team-mvp.md:64,70` | 旧チーム用 Worker の接続先 | 凍結資料として保存 |
| `apps/felsmata/docs/sources/engineering/felsmata-architecture.md:192` | 旧個人用 Worker の接続先 | 凍結資料として保存 |

〔観測〕Git 管理外の設定と外部サービス。変更は当日に行う。

| 設定・対象 | 切り替え時の扱い |
|---|---|
| iOS の `apps/felsmata/ios/Config/App.xcconfig` | `FELSMATA_API_URL` を新 API にする。xcconfig の表記は `https:/$()/felsmata-api.felsmata.workers.dev` |
| WEB ビルド用の `VITE_API_BASE_URL` | 本番 JS に旧 API が埋め込まれているので、新 API を指定して再ビルドする |
| Supabase Auth の Site URL / Redirect URLs | Site URL を新 WEB にし、Redirect URLs の旧 WEB 向け項目はパスを保って新 WEB に置き換える |
| Google OAuth | Google からの戻り先は Supabase の `/auth/v1/callback`。Google 側の設定変更は不要 |
| Notion インテグレーションの Redirect URI | `https://felsmata-api.felsmata.workers.dev/oauth/notion/callback` にする。API はリクエスト URL からこの URI を組み立てる |
| 外部 AI（Dots / Muse / Glockbot）の MCP 接続先 | 使用中のものを `https://felsmata-api.felsmata.workers.dev/mcp` にする |
| 旧 Worker の `felsmata-worker`、`butchingu-team-staging` | 両方とも URL は同時に変わる。旧アプリは修正しない |

## 切り替え当日

〔AI の整理〕止まるのは手順 4（サブドメインの変更）から。API 自体は新 URL で動く見込みだが、証明書の反映に時間がかかる可能性がある。止まる分数は分かっていない。WEB は手順 6 の再デプロイまで、iOS は手順 8 の入れ直しまで API につながらない。CORS と CSP は事前に新旧両方を許しておくので、切り替えの前後どちらでも止まらない。

**事前（サブドメインを変える前。旧 URL はまだ使える）**

1. **本人の OK が要る**。この PR をマージする。
2. **本人の OK が要る**。`backend/api` を再デプロイする。`wrangler.toml` の vars が反映され、CORS が新旧両方の WEB オリジンを許すようになる。API と WEB の現行デプロイの Version ID を、戻し先として控える。
3. iOS と WEB の新しいビルドを先に作っておく（配らない）。iOS は `App.xcconfig` の `FELSMATA_API_URL` を新 API にし、WEB は `VITE_API_BASE_URL` を新 API にしてビルドする。WEB の `dist/_headers` の `connect-src` に新旧両方の API があることを確かめる。

**切り替え**

4. **本人の OK が要る**。本人が Cloudflare ダッシュボードで `felsmata` の空きを確かめ、アカウントのサブドメインを `felsmata` に変える。この時点で旧 URL は使えなくなる。
5. `https://felsmata-api.felsmata.workers.dev/health` が HTTP 200 を返すまで待つ。
6. **本人の OK が要る**。手順 3 で作った WEB を `butchingu-web` にデプロイする。
7. **本人の OK が要る**。本人が Supabase の Site URL と Redirect URLs を新 WEB にする。
8. **本人の OK が要る**。手順 3 で作った iOS を TestFlight または Xcode で入れ直す。API URL はビルド時に `Info.plist` に入るので、インストール済みのビルドは旧 API を向いたまま。
9. **本人の OK が要る**。Notion や外部 AI を使っていれば、Redirect URI と MCP 接続先を新 API にする。
10. 確かめる: 新 WEB でログインし、ログイン後に新 WEB に戻ってグループとタスクを読める（CORS）。入れ直した iOS からも API を呼べる。

**あとで**

11. **本人の OK が要る**。落ち着いたら、後続 PR で CORS の旧 WEB オリジンと CSP の旧 API を消す。

## 戻し方

〔未決〕解放された旧名を他の人が取得すると戻せない可能性がある。旧名を再取得できるかは確認できていない。

〔AI の整理〕本人の OK を得て、本人がダッシュボードでサブドメインを `kento-kaduno-lp` に戻す。旧 URL の復旧を確認してから、Supabase の Site URL と Redirect URLs を旧 WEB に戻す。すでに切り替えたものは、WEB・API は控えた Version ID、iOS は旧 API を向くビルド、Notion・外部 AI は旧接続先に戻し、手順 10 の確認を旧 URL で行う。
