# ブッチング — チームの働き方を相談する

SwiftUIの「わたし／チーム／設定」と、Cloudflare WorkersのAPI・ジョブで構成するチームアプリです。iOS 26以上。FELSTUNINGと共通のSupabase Authを維持し、本人用stagingではチーム・本人データ・認証セッション・送信待ちをSupabase Postgresで管理しています。本人APIは本人JWTとRLSでアクセスします。

- AppleヘルスケアとOuraの日次値、EventKit・Google Calendarの予定から、今日の余裕を計算します。
- 新規登録はGoogleです。Slackはワークスペース連携と相談・通知に使います。既存のSlackチームと招待リンクにも対応しています。
- チーム画面にはブッチングIDによる招待、Googleカレンダーの共通の空き時間検索と会議登録を実装しています。チームの新機能の利用状況と外部サービスの設定は[0.7.0の配信記録](docs/release-0.7.0-19.md)にまとめています。
- 本人が確認したチームに、総合スコアと項目別スコア／総合のみ／非公開を設定できます。健康の実測値は本人専用です。
- ホームで授業・作業・移動も含む予定密度と一日の流れを確認し、会議後の体感・タグを本人専用で記録できます。所属チームの共有スコアを比較できます。
- Jevは本人の許可を得た要約特徴から会議参加の選択肢を提案します。重要度・変更可否などの条件をアプリ側で検証します。
- iPhoneの「無理ぽ」から、相談の種類・宛先・編集した本文を確認して送信します。予定の自動辞退・自動変更は行いません。旧方式の本人向け確認DMの自動送信は停止します。
- 結果不明のSlack送信は自動再送せず、確認が必要な状態として保存します。

2026-10-22の共通認証・Slack・チーム管理更新は [連携更新記録](docs/auth-slack-team-2026-10-22.md) を参照してください。2026-11-02に追加したGoogleログイン（FELSMATAと同じGoogleアカウント・同じSupabaseユーザー）は [Googleログイン記録](docs/auth-google-2026-11-02.md) を参照してください。同日、TestFlight **`0.6.0 (18)`** を「ブッチング 本人テスト」へ配信しました（[配信記録](docs/release-0.6.0-18.md)）。

2026-10-28の調査・今後の設計は [D1利用制限の原因と対応](docs/d1-usage-investigation-2026-10-28.md)、[Cloudflare・Supabase構成とSlack複数ワークスペース](docs/backend-architecture-options-2026-10-28.md)、[会議後の振り返り・個別最適化計画](docs/personalization-plan-2026-10-28.md) にまとめています。バックエンド移行・課金変更・個別学習の実装完了を示すものではありません。

2026-10-29の実装では、Oura欠測時のApple Health補完、会議前後の3択通知、オフライン回答、180日の個人学習、DB差分保存、根拠と同意に基づくAI支援を追加しました。指定チャンネルへの自律予告は別許可・予算確認が必要です。[実装と検証の記録](docs/implementation-notifications-personalization-2026-10-29.md)と[JSON契約](docs/json-contracts/README.md)を参照してください。本番配信・実機確認・Supabaseへの全面切替は未完了です。

2026-10-30の全領域移行、権限分離、差分同期・軽量な版確認、逆移行手順と `0.4.0 (14)` 候補の状態は[移行版の実装・配信記録](docs/supabase-runtime-release-2026-10-30.md)にまとめています。移行SQL・ローカル検証は[Supabase runtime](supabase/README.md)を参照してください。

同日の本体アプリの変更とシミュレーター検証は [ホーム・チーム・設定UIの調整](docs/ui-improvements-2026-10-28.md) を参照してください。

今回のUIを含むTestFlight `0.3.0 (13)` の配信状態は [ビルド13の記録](docs/release-0.3.0-13.md) を参照してください。

APIは [docs/team-api.md](docs/team-api.md)、構成・運用は [docs/team-mvp.md](docs/team-mvp.md)、iOSの設定は [ios/README.md](ios/README.md) を参照してください。`ios-mock/` は画面の参照として維持します。

0.3.0の変更と配信・受け入れ状況は [リリース記録](docs/release-0.3.0.md)、Jevの入出力は [判断仕様](docs/jev-attendance-contract.md) を参照してください。

## 開発と検証

```sh
npm ci
npm run typecheck
npm test
npm run build
cd worker
npx wrangler d1 migrations apply butchingu-team --local
npx wrangler dev
```

Workerの公開設定は `worker/wrangler.toml`、秘密値の名前は `worker/.dev.vars.example` にあります。既定設定はローカル専用で、本番配布を意図的に拒否します。秘密値をチャット、Git、ログへ記載しないでください。

```sh
cd ios
xcodegen generate
xcodebuild -project Butchingu.xcodeproj -scheme Butchingu \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
```

実機用には公開HTTPSの `BUTCHINGU_API_URL`、Apple Developerの署名・Sign in with Apple・HealthKitの設定が必要です。利用者向けリリースは接続先をビルド時に固定します。

## 現在の配布状況

2026-11-12、**0.7.0 (19)** を既存の内部グループ「ブッチング 本人テスト」に配信し、接続先の共有DBにチーム機能を適用しました。Googleでログインしてメンバーを招待し、共通の空き時間から会議を設定できます。共有スコアの更新は、設定した通知先で受け取れます。Discord・LINEはBot設定待ちです。[利用手順と検証記録](docs/release-0.7.0-19.md)

同日、Googleでアカウントを選んだ後にアプリへ戻る処理を修正し、**0.7.1 (20)** を同じ内部グループに配信しました。自動で戻らない場合は「ブッチングに戻る」から続けられます。[修正と検証の記録](docs/release-0.7.1-20.md)

Cloudflareのstagingへ配布済みです。写真保存は後回しとし、R2は無効です。`worker/wrangler.staging.toml`には専用リソースの公開IDを含みますが、OAuth資格情報・署名秘密鍵は含めません。

共有範囲を3項目から直接選べる修正、スケルトンの追加、キャッチコピー削除とUIの簡素化を含む **`0.3.0 (11)`** を2026-10-23に「ブッチング 本人テスト」へ配信しました。App Store Connect APIで `VALID`・`IN_BETA_TESTING`・対象内部グループへの割当を確認済みです。単体118件を確認（想定文言を修正した2件を含む関連14件の再実行成功）、UI14件が成功しました。最終の画面・スケルトンも再描画して目視確認済みです。[変更内容と共有設定の手順](docs/release-0.3.0-11.md)を参照してください。

招待リンクの全文表示・作成時の自動コピー・同じ端末での再表示を改善した **`0.3.0 (10)`** を「ブッチング 本人テスト」へ配信しました。App Store Connect APIで `VALID`・`IN_BETA_TESTING`・内部グループ割当を確認済みです。単体106件、関連単体13件・UI9件、拡大文字の最終UI2件が成功しました。実機での他アプリへの貼り付けと招待相手の参加は確認が残ります。[招待リンクの変更内容と手順](docs/release-0.3.0-10.md)を参照してください。

2026-10-22にTestFlight **`0.3.0 (8)`** を既存の「ブッチング 本人テスト」へ配信し、App Store Connect APIで `VALID`・`IN_BETA_TESTING`・内部グループ割当を確認しました。FELSTUNINGと同じSupabase AuthでSlackログインを有効化し、Slackトークン更新・送信前の再試行・チームとメンバー管理・共有設定を改善しました。Worker 385件、Web 11件、iOS単体91件と最終関連35件、型チェック・ビルド・公開スモーク11件が成功しています。実機の認証完了とSlack投稿の到達は確認が残ります。[連携更新・実機手順](docs/auth-slack-team-2026-10-22.md)を参照してください。

前版0.3.0（7）では招待一覧でコピー・共有・取消が同時に反応する不具合を修正し、取消確認とコピー結果の確認を追加しました。実機での他アプリへの貼り付けは確認が残ります。[コピー修正の検証記録・実機手順](docs/release-0.3.0-7.md)を参照してください。

前版0.3.0（6）で、授業・作業・移動を含む全予定の負荷、開催場所・オンライン／対面表示、Jev schema 2と新しい送信許可、チーム作成・招待発行／参加の再試行を実装しました。相談・辞退の連絡は会議限定です。Worker 331件、Web 11件、型チェック、公開スモーク11件を確認しました。

前版0.3.0（6）ではstaging Worker `725fa540-cf68-488e-8813-c2bb4a1f6e94` へ0005/0006移行とAPIを反映しました。Oura・Googleの接続設定も維持されています。新しいJev送信範囲の許可と実データでの提案、招待された本人の実機参加、Slack相談文の実投稿・到達は受け入れ確認が残ります。[前版のリリース・実機手順](docs/release-0.3.0-6.md)、[Jevの入出力](docs/jev-attendance-contract.md)を参照してください。

前版のSlack照会エラーはGET形式へ修正済みで、2026-10-20 22:59に本人の投稿先保存をサーバーでも確認しました。[前版の検証記録](docs/release-0.3.0-5.md)に経緯を残しています。

## 旧コード

`web/`、`worker/src/web/`、`worker/src/{run,evaluate,google,slack,...}.ts`、`worker/migrations/` は旧Web／本人用実験の履歴です。現在のWorkerエントリーから到達しません。旧DBやFELSTUNINGのアカウント・接続トークンは自動移行しません。`docs/01_prd.md`・`docs/02_architecture.md`・`docs/03_legal.md` は旧資料です。
