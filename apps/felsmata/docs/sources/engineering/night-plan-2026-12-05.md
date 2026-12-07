# 夜間実装計画書（2026-12-04 20:45 〜 12-05 09:00 JST）

設計: Claude Fable ／ 対象: `todo.json` の未完了120行 ／ 参照は rid（R###）。Issue 番号は後で機械置換するので、rid は範囲表記にせず1件ずつ書く。

## 0. 結論

- 土台4つ（S01 ルール、S02 シェル、S03 認証、S04 データモデル）を最初の2時間で並列に入れる。以降はタブ単位で画面を作り直し、作り直したタブの旧コードをその場で消す。
- タブは5つで確定: **集める・今日・見通し・コンディション・わたし**。会話でのタスク分解（B1）はタブにせず、「集める」から開く1画面にする。
- 積み先は `feat/night-rebuild`。Watch・取り込み・ブッチングは他とファイルが重ならないので、そこから分岐した独立ブランチで並走する。
- 12時間で120行は容量を超える。**切る順は P2 → P1 の画面 → P1 のロジック**。P0 と土台は切らない。切った rid は朝の報告に「未着手／型とマイグレーションまで／画面まで」の3区分で書く。
- 今夜やらないこと: main 変更・マージ・force push、Worker デプロイ、リモート Supabase／Cloudflare の変更、`LIFE_DEFENSE_ENABLED` の変更（`"false"` のまま）、課金、秘密情報の読み書き、`kentoaine/butchingu` の変更。マイグレーションはファイルを書くだけ。

## 1. 時間割

| 時刻 | 内容 | ステップ |
|---|---|---|
| 20:45–22:45 | 最初のバッチ（土台） | S01 S02 S03 S04 |
| 22:45–02:30 | P0 の画面と機能 | S05 S06 S07 S08 S09 S10 S11 |
| 23:00–03:00 | 独立ブランチ（並走） | S12 Watch、S13 取り込み |
| 02:30–04:00 | ブッチング連携 | S14 |
| 04:00–07:00 | P1 | S15 S16 S17 S18 S19 S20 |
| 07:00–08:15 | P2 | S21 |
| 08:15–09:00 | 全体検証、独立ブランチの取り込み、PR 作成（マージしない）、報告 | — |

## 2. 検証コマンド（略号）

| 略号 | コマンド |
|---|---|
| V-RH | `cd packages/felsmata-rhythm && npm install && npm test && npm run typecheck && npm run lint` |
| V-WK | `cd apps/felsmata-worker && npm install && npm test && npm run typecheck && npm run lint`（`npm run check` は `wrangler deploy --dry-run` を含むので使わない） |
| V-IOS | `cd native/ios && xcodegen generate && mkdir -p FELSMATA.xcodeproj/project.xcworkspace/xcshareddata/swiftpm && cp Config/Package.resolved FELSMATA.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/ && xcodebuild test -project FELSMATA.xcodeproj -scheme FELSMATA -destination "platform=iOS Simulator,id=$SIM_ID" -disableAutomaticPackageResolution CODE_SIGNING_ALLOWED=NO` |
| V-UI | V-IOS の scheme を `FELSMATA-UI` に替える |
| V-WATCH | `xcodebuild build -project FELSMATA.xcodeproj -scheme FELSMATAWatch -destination "generic/platform=watchOS Simulator" CODE_SIGNING_ALLOWED=NO` |
| V-LINT | `swiftlint lint --strict --config native/ios/.swiftlint.yml` |
| V-SG | `slopguard check --worktree` |
| V-ALL | `scripts/verify.sh all`（S01 で作る。上の全部を順に実行） |

- `npm run lint` と `scripts/verify.sh` は S01 完了後に使える。それまでは lint を除いた形で回す。
- `Config/Secrets.xcconfig` が無ければ `Secrets.xcconfig.example` をコピーする。既存は上書きしない・中身を読まない。
- `SIM_ID` は `xcrun simctl list devices available` から選ぶ。

## 3. ステップ一覧（依存順）

担当の考え方: **Opus**＝構造を決める部分と計画ロジック、**Sonnet**＝画面の量産、**Codex**（gpt-6.2-astra）＝TypeScript・SQL・ツール設定、**Gemini**＝既存資料の読み込みと文言。

### 3.1 土台

| ID | 目的 | 触るディレクトリ | 担当（理由） | rid | 検証 | ブランチ |
|---|---|---|---|---|---|---|
| S01 | コードルールを機械で止める。SwiftLint・ESLint・slopguard 追加ルール・ローカル検証スクリプト | `scripts/`、`native/ios/.swiftlint.yml`、`apps/felsmata-worker/eslint.config.js`、`packages/felsmata-rhythm/eslint.config.js`、両 `package.json`、`.slopguard.json`（`slopguard add-rule` 経由のみ） | Codex（設定とスクリプトが中心） | なし | V-ALL、V-SG | `feat/night-rebuild` |
| S02 | 新しいアプリシェル（5タブ）とデザインシステム | `native/ios/FELSMATA/Shell/`、`DesignSystem/`、`Copy/`、`Root/RootView.swift`、`FELSMATATests/`、`FELSMATAUITests/` | Opus（以後の全画面の型を決める） | #124 | V-IOS、V-UI、V-LINT | `feat/night-rebuild` |
| S03 | Supabase Auth の Google ログインを固め、Apple ログインを足す | `native/ios/FELSMATA/Auth/`、`native/ios/project.yml`、`FELSMATATests/` | Sonnet（既存の流れの整理と追加） | #53 | V-IOS | `feat/night-rebuild` |
| S04 | タスクのデータモデル拡張（詳細、重要度・緊急度、プロジェクト、締切変更可否、分割可否、元ソース）と配分器への反映 | `supabase/migrations/`、`packages/felsmata-rhythm/`、`apps/felsmata-worker/src/`（`task-context.ts`、`user-tasks.ts`、`validate.ts`） | Codex（SQL と TS の型・テスト） | #65 #66 #68 #70 | V-RH、V-WK | `feat/night-rebuild` |

### 3.2 P0

| ID | 目的 | 触るディレクトリ | 担当（理由） | rid | 検証 | ブランチ |
|---|---|---|---|---|---|---|
| S05 | 「集める」タブ。プロジェクト別の一覧、編集、確かめる箱（通話・録音・取り込みの抽出結果を保存前に確認、重複の統合）、会話で分解する1画面 | `Features/Collect/`、`Features/Decompose/`、Worker `user-tasks.ts`・`split-voice/call-tools.ts`、旧 `Tasks/`・`TaskImport/` を削除 | Sonnet（画面が多い）。重複統合の Worker 側だけ Codex | #58 #59 #69 #121 | V-IOS、V-WK | `feat/night-rebuild` |
| S06 | 「今日」タブ。いま1つ（A1）、最初の一歩、リズムの輪（A4、輪にラベル）、タイマー実績、完了と振り返り、未着手の検知、通知の抑制と理由の記録 | `Features/Today/`、`Features/Focus/`、`Notifications/NudgePlanner.swift`、Worker `focus.ts`・`interruption-policy.ts`、旧 `Home/` を削除 | Opus（今日の体験の中心。通知判断の変更を含む） | #77 #78 #79 #122 #123 #154 #155 #156 | V-IOS、V-WK | `feat/night-rebuild` |
| S07 | 「見通し」タブ。週の負荷、守る時間、入り切らない分の表示 | `Features/Outlook/`、`Plan/LifeDefense*.swift`（場所は動かさない）、旧 `Plan/PlanView.swift` を削除 | Sonnet（既存の復号と文言を再利用する画面） | #85 #86 #115 | V-IOS | `feat/night-rebuild` |
| S08 | 「コンディション」タブ。睡眠段階と規則性、主観の入力、欠測と確信度、体調データが無い日の扱い、相談先の案内 | `Features/Condition/`、`Records/`・`Wellbeing/` のロジックを移す、Worker `health-context.ts`・`sleep-rhythm.ts` | Sonnet（画面）＋ Gemini（健康の文言を表現ガードレールに照合） | #99 #100 #101 #102 #106 #114 #120 | V-IOS、V-WK、V-SG | `feat/night-rebuild` |
| S09 | 「わたし」タブと安全・運用。Keychain、エクスポート、退会、トークン保管の暗号化、監査ログと承認、監視、N=1、クラッシュ、不具合の入口 | `Features/Me/`、Worker `src/audit.ts`・`src/export.ts`（新規）、`supabase/migrations/`、旧 `Settings/` の画面を削除 | Opus（安全に関わる判断が多い） | #142 #143 #144 #145 #146 #148 #164 #165 #167 #168 | V-IOS、V-WK | `feat/night-rebuild` |
| S10 | 通話の P0。主観体調の保存、要約と決めた行動の保存、通話できないときのチャット | Worker `split-voice/`・`conversation.ts`・`call-followup.ts`、`Features/Today/Chat/` | Codex（Worker のツール定義とテスト）。チャット画面は Sonnet | #109 #110 #111 | V-WK、V-IOS | `feat/night-rebuild` |
| S11 | カレンダー。Apple Calendar の読み取り（EventKit）、予定のタスク化、計画の反映（端末のカレンダーへ、承認つき） | `native/ios/FELSMATA/Calendar/`（新規）、`App/Info.plist`、Worker `google.ts`（読み取りのまま） | Sonnet（EventKit の定型） | #125 #126 #127 | V-IOS | `feat/night-rebuild` |

### 3.3 独立ブランチ

| ID | 目的 | 触るディレクトリ | 担当（理由） | rid | 検証 | ブランチ |
|---|---|---|---|---|---|---|
| S12 | Watch アプリ。録音 → iPhone へ転送 → 文字起こし → タスク抽出 → 「集める」の確かめる箱。今やること・開始と完了、コンプリケーション、残量の声かけ、録音の同意 | `native/ios/FELSMATAWatch/`、`FELSMATAWatchShared/`、`FELSMATAWatchWidgets/`（新規）、`FELSMATA/Watch/`、`FELSMATA/Capture/`（新規）、Worker `src/capture.ts`（新規）、`project.yml` | Opus（端末間の転送と失敗時の扱い） | #60 #147 #159 #161 #162 #163 | V-WATCH、V-IOS、V-WK | `feat/night-watch-capture`（`feat/night-rebuild` の S04 完了点から分岐） |
| S13 | Google Tasks／Notion の一方向取り込み | Worker `src/integrations/`（新規）、`supabase/migrations/`、`Features/Me/Integrations/`、`Features/Collect/Import/` | Codex（Worker と SQL）。画面は Sonnet | #128 #129 #130 #131 #132 #133 #134 #135 #136 | V-WK、V-IOS | `feat/night-import`（同上） |
| S14 | ブッチング連携の FELSMATA 側と契約書 | Worker `src/butching/`（新規）、`apps/butchingu-bridge/CONTRACT.md`・`contract/`、`supabase/migrations/`、`Features/Outlook/Butching/` | Codex（契約テスト）。契約書の文章は Gemini | #88 #89 #93 #94 | V-WK、V-IOS | `feat/night-butching`（S07 完了点から分岐） |

S12 の方針: Watch は `AVAudioRecorder`（AAC・モノラル）で録音し、`WCSession.transferFile` で iPhone へ送る。iPhone が端末内で文字起こしし、**テキストだけ**を Worker の `POST /v1/captures` に送ってタスク候補を受け取る。音声はサーバーに送らず、文字起こし後に端末から消す（#143 の端末内原則と既存の「音声は保存しない」に合わせる）。端末内の文字起こしが使えないときだけ、同意の上で音声を Worker に送る経路を用意する。iOS 26 の音声認識 API は実装前に Apple の公式ドキュメントで確認する。

S13 の決定事項（本人の方針どおり）:

- 外部 → FELSMATA の一方向だけ。外部には書かない（#134 はこれで決定）。
- 完了済みは取り込まない。
- 重複排除は元 ID（`provider` ＋ `external_id`）。再取り込みで増えない。
- 解除時はタスクを残し、リンクの行だけ消す。トークンは失効させて消す。
- Google Tasks は既存の `POST /v1/google/exchange` の経路に `tasks.readonly` を足す。Notion は Worker 経由の OAuth で、トークンは Worker 側（Supabase のサービスロールでしか読めない表）に保存し、端末には渡さない。
- Worker の新規ルート: `GET /v1/integrations`、`GET /v1/integrations/notion/authorize`、`GET /v1/integrations/notion/callback`、`DELETE /v1/integrations/:provider`、`GET /v1/import/sources`、`POST /v1/import/preview`、`POST /v1/import/commit`、`GET /v1/import/status`。
- Google Tasks API と Notion API（データソースの扱いは版で変わる）は、実装前に公式ドキュメントで現行版を確認する。

### 3.4 P1・P2

| ID | 目的 | 触るディレクトリ | 担当（理由） | rid | 検証 | ブランチ |
|---|---|---|---|---|---|---|
| S15 | タスク項目の P1（繰り返し、自他、依存、場所・機材、資料、工数補正、目標、委任、負荷の推定、抜け漏れ確認、発生源、PDF・画像からの抽出） | `supabase/migrations/`、rhythm、Worker、`Features/Collect/` | Codex（列と型が中心） | #61 #62 #63 #64 #67 #71 #72 #73 #74 #75 #76 | V-RH、V-WK、V-IOS | `feat/night-rebuild` |
| S16 | 計画ロジックの P1（体調での再配置、依存・移動・場所、連続回避と切替、処理能力、遅延時の再分解、滞在場所と休日、退勤後の回復） | `packages/felsmata-rhythm/`、Worker `planning.ts` | Opus（配分器の不変条件を崩さない） | #83 #87 #90 #91 #92 #95 #96 | V-RH、V-WK、V-SG | `feat/night-rebuild` |
| S17 | 実行支援・声かけ・学習の P1（集中モード、アプリ制限、不応答理由、モデル切替、共有シート、反応の学習、工数の学習、体調での声かけ、効果の学習、Siri、オフライン登録） | `Focus/`、`Notifications/`、`FELSMATAShare/`（新規）、Worker | Sonnet（個別の小機能が多い） | #80 #81 #112 #113 #137 #150 #152 #157 #158 #160 #166 | V-IOS、V-WK | `feat/night-rebuild` |
| S18 | オンボーディングの P1（やりたいこと、声とキャラクター、初期ベースライン、生活拠点） | `Onboarding/`、Worker `onboarding.ts` | Sonnet（画面の追加） | #54 #55 #56 #57 | V-IOS、V-WK | `feat/night-rebuild` |
| S19 | 可視化の P1（変更理由、睡眠リズム、週次・月次、時間配分と声かけ履歴、体調の履歴、時間帯別、他社ウェアラブル） | `Features/Condition/`、`Features/Outlook/`、`Features/Me/` | Sonnet（グラフ部品の再利用） | #103 #104 #105 #116 #117 #118 #119 | V-IOS、V-LINT | `feat/night-rebuild` |
| S20 | 外部 AI・運用の P1（MCP の土台、下調べ依頼、壁打ち、漏洩検知、記憶の矛盾と共有範囲、評価、課金と管理者画面） | Worker `src/agents/`（新規）、`Features/Outlook/Agents/` | Codex（Worker 中心） | #138 #139 #141 #149 #151 #169 #170 | V-WK、V-IOS | `feat/night-rebuild` |
| S21 | P2 | 各所 | Sonnet（残り時間で量をこなす） | #82 #84 #97 #98 #107 #108 #140 #153 #171 #172 | V-ALL | `feat/night-rebuild` |

今夜はコードにできない行（理由つきで、やる範囲を固定する）:

| rid | 理由 | 今夜やる範囲 |
|---|---|---|
| #148 | バックアップはリモート Supabase の設定 | 復旧手順書の下書きと、本人の確認手順（§7） |
| #170 | 課金は禁止 | 権限と表の設計まで。決済の実装はしない |
| #172 | 金銭報酬は課金に当たる | 設計メモを S21 の PR 説明に書くだけ |
| #81 | Screen Time は配布権限の申請が要る | `project-screentime.yml` 側のビルドで動く所まで。本線の `project.yml` には入れない |
| #127 | Google カレンダーへの書き込みは権限の再同意とリモート設定が要る | EventKit で端末のカレンダーへ、承認つきで反映する所まで |
| #93 | 外部への送信はブッチング側の実装と配布が要る | 文面の生成、送信前の承認、履歴まで。送信はしない |
| #167 | 外部 SDK はアカウントと課金が要る | MetricKit で端末内に集め、#168 の入口から送れるようにする |
| #106 | 「異常傾向」の定義と文言が未決 | コンディションタブに、条件なしの常設の案内（「気になることが続くときは医療機関に相談できます」）を置く。傾向で出す版は未決 |

## 4. 決定論的なルール（S01 の中身）

散文のルールは足さない。下の表の仕組みで止める。

| 守らせること | 仕組み | 置き場所 |
|---|---|---|
| グラフ・円に意味のラベル | 部品 `FMRing`・`FMBars`・`FMBand` の初期化子が `label: FMChartLabel`（必須・空文字不可）を取る | `DesignSystem/` の型とテスト |
| 画面で生のグラフを描かない | slopguard `ds-raw-chart`: `\.trim\(from:|Gauge\(|Chart\s*\{` を `native/ios/FELSMATA/Features/**` で block | `.slopguard.json` |
| 色・文字サイズの直書き禁止 | slopguard `ds-raw-style`: `Color\(red:|\.font\(\.system\(size:` を `Features/**` で block | 同上 |
| 文字を減らす | 画面の文言は `Copy/FMCopy*.swift` だけに置く。`CopyBudgetTests` が画面ごとの本数（12本以内）と長さ（1本16字以内、注記は別枠で40字以内）を検査 | テスト |
| 画面に文字列を直書きしない | slopguard `feature-inline-copy`: `Text\("[^"\\]*[ぁ-んァ-ヶ一-龠]` を `Features/**` で block | `.slopguard.json` |
| 健康の断定表現の禁止 | slopguard `health-claim-wording`: `疲れています|ストレスが高い|睡眠不足です|回復します|休むべき|断りましょう` を Swift と Worker の `src/**` で block（語は `core-design-2026-12-04.md` §6.2 と `docs/legal/expression-guardrails.md` から） | 同上 |
| `LIFE_DEFENSE_ENABLED` を変えない | slopguard `life-defense-flag-locked`: `LIFE_DEFENSE_ENABLED\s*=\s*"true"` を `apps/felsmata-worker/wrangler.toml` で block | 同上 |
| 外部には書かない | slopguard `integration-write-scope`: `googleapis\.com/auth/(tasks|calendar|calendar\.events)"` を block（`.readonly` だけ通る）。取り込み元の型 `ImportSource` は `listContainers` と `listOpenItems` しか持たない。テストで fetch の宛先を許可リストと照合 | `.slopguard.json`、型、テスト |
| トークンをログに出さない | slopguard `worker-token-log`: `console\.\w+\([^)]*(token|secret|authorization)`（大文字小文字を無視）を Worker `src/**` で block | 同上 |
| 計画ロジックの決定論 | 既存の `nondeterministic-rhythm` ほか3件をそのまま使う。S16 の新ファイルは既存の glob（`packages/felsmata-rhythm/src/**`）に入る | 既存 |
| Swift の構造 | SwiftLint `--strict`。`force_unwrapping`、`force_try`、`force_cast`、`implicitly_unwrapped_optional`、`file_length`（300）、`type_body_length`（200）、`function_body_length`（50）、`cyclomatic_complexity`（10）。`included` は新しいディレクトリだけ（`Shell`、`DesignSystem`、`Copy`、`Features`、`Capture`、`Calendar`、`FELSMATAWatch`、`FELSMATAWatchShared`、`FELSMATAWatchWidgets`）。旧ディレクトリは消す前提なので対象にしない | `native/ios/.swiftlint.yml` |
| TypeScript の構造 | typescript-eslint の型つき strict。新規ディレクトリ（`src/integrations`、`src/butching`、`src/agents`、`src/capture.ts`、`src/audit.ts`、`src/export.ts`、rhythm の新規ファイル）は全ルール error。既存ファイルは、現状で通るルールだけを error にする。抑制コメントは使わない | 各 `eslint.config.js` |
| Swift と TS の型のずれ | `packages/felsmata-rhythm/fixtures/task-v2.json` を両方のテストで復号する（既存の `today-response.json` と同じやり方） | テスト |
| 最大文字サイズ | 優先しない。シェルの根に `.dynamicTypeSize(...DynamicTypeSize.xxxLarge)` を1か所だけ置く | `Shell/AppShell.swift` |

slopguard の扱い:

- ルールは `slopguard add-rule --id … --pattern … --message …` で足す。`.slopguard.json` を手で編集しない。`disable`・`severity`・`allow_paths`・`max_added_lines`・ベースラインは触らない。
- 正規表現で足りるものは slopguard、構文木が要るものは SwiftLint／ESLint に置く。同じ検査を2か所に書かない。抑制コメントの禁止は slopguard に同種の組み込みがあるかを先に確かめ、あれば足さない。
- `scope: "code"` が文字列リテラルを検査対象に含むかは、わざと違反する1行で確かめてから登録する。含まないなら `scope` を変える（`slopguard add-rule --help` で確認）。
- `max_added_lines` は 400。作業単位を 400行以内のコミットに分ける。分けられない単位が出たら、緩めずに止めて本人に提案する。

## 5. 最初のバッチ（20:45–22:45）

U1・U2・U3・U4・U5 は**同時に走らせてよい**。触るファイルは重ならない。合流は U1 → U3 → U4 → U2 → U5 の順でコミットし、最後に V-ALL と V-SG を通す。`project.yml` を触るのは U4 だけ。

共通の指示（全単位）:

- ブランチは `feat/night-rebuild`。push は通常の push だけ。force push・main への操作・PR のマージはしない。
- 抑制コメント、`as any`、テストの skip、回避策のコメントは書かない。既存テストの期待値は変えない。
- `.env`、`Secrets.xcconfig`、`.dev.vars` は開かない。
- 単位の範囲外のファイルを直したくなったら、直さずに報告する。

### U1 ルールと検証スクリプト（Codex）

- 作るファイル
  - `scripts/verify.sh`: 引数 `rhythm | worker | ios | watch | lint | all`。中身は §2 のコマンド。失敗した時点で非0で終わる。`swiftlint`・`xcodegen`・`slopguard` が無いときは、何が無いかを表示して非0で終わる。`wrangler deploy` は呼ばない。
  - `native/ios/.swiftlint.yml`: §4 のとおり。
  - `apps/felsmata-worker/eslint.config.js`、`packages/felsmata-rhythm/eslint.config.js`: §4 のとおり。
  - 両 `package.json` に `"lint": "eslint ."` と devDependencies（`eslint`、`typescript-eslint`）。lock も更新。
- slopguard: §4 の表のルールを `slopguard add-rule` で登録する。登録のたびに、違反する1行を一時ファイルで作って止まることを確かめ、一時ファイルは消す。
- 既存コードの扱い: 既存の TS が新ルールに落ちたら、ルールの適用範囲を新規ディレクトリに絞る。既存コードの書き換えと抑制はしない。
- テスト: `scripts/verify.sh rhythm` と `scripts/verify.sh worker` が通る。`scripts/verify.sh lint` は対象ディレクトリがまだ空でも0で終わる。
- 触らない: `src/**` の実装、`native/ios/FELSMATA/**`、`project.yml`。

### U2 シェルとデザインシステム（Opus）

- 作るファイル
  - `native/ios/FELSMATA/DesignSystem/`: `FMTokens.swift`（色・余白・角丸・文字。既存 `Design/Theme.swift` の値を移す）、`FMChartLabel.swift`、`FMRing.swift`、`FMBars.swift`、`FMBand.swift`、`FMCard.swift`、`FMDock.swift`（下部の操作。`safeAreaInset` に置く）、`FMBigNumber.swift`、`FMChip.swift`。
  - `native/ios/FELSMATA/Shell/`: `AppTab.swift`（`enum AppTab: Int, CaseIterable { case collect, today, outlook, condition, me }`。並びはこの順）、`AppShell.swift`（`TabView`、初期タブは `today`）、`AppRouter.swift`（通知・ウィジェット・URL からの着地先）。
  - `native/ios/FELSMATA/Copy/FMCopy.swift`: タブ名（集める・今日・見通し・コンディション・わたし）とグラフのラベルだけ。
  - テスト: `FELSMATATests/AppTabTests.swift`（5タブと並び）、`FMChartLabelTests.swift`（空ラベルを作れない）、`CopyBudgetTests.swift`（§4 の本数と長さ）。`FELSMATAUITests/NavigationSmokeTests.swift` を5タブに合わせて更新。
- 既存コードの扱い
  - `Root/RootView.swift`: `MainTabView` を削除し、`.signedIn` で `AppShell()` を出す。サインイン・オンボーディングの分岐は残す。
  - 今夜の間は各タブに旧画面を仮に載せる: 集める ← `TasksView`、今日 ← `HomeView`、見通し ← `PlanView`、コンディション ← `Wellbeing/` と `Records/` の画面（これで到達できなかった睡眠・ストレス・記録に届く）、わたし ← `SettingsView`。載せ替えは S05〜S09 が行い、その時点で旧画面を消す。
  - 残す: `App/`（`APIClient`、`AppConfig`、`AppModel` は S05〜S09 で画面ごとに小さな store に切り出す）、`Auth/`、`Calls/`、`SplitVoice/`、`Device/`、`Memory/`、`Character/`、`Notifications/` のサービス、`Focus/` のロジック、`Today/TodayResponse.swift`・`TodayPlan.swift`、`Plan/LifeDefense.swift`・`LifeDefenseCard.swift`・`DeadlineAllocation.swift`（slopguard の glob があるので場所を動かさない）。
  - 捨てる（このバッチで）: `Design/Glass.swift`・`Skeleton.swift` のうち移し終えた分、`Wellbeing/WellbeingTabs.swift`。
  - 捨てる（後のステップで）: `UIProposals/` は A1・A4・B3 の部品を S05・S06 が移し終えたら丸ごと削除。`Home/`、`Tasks/` の画面、`Plan/PlanView.swift`、各 `*PreviewScreen.swift`。
- 画面の約束: 1画面の主操作は1つで `FMDock` に置く。キャラクターの立ち姿は「今日」に残す。
- 触らない: `project.yml`（XcodeGen がフォルダごと取り込む）、`Info.plist`、`Auth/`、Worker、rhythm。

### U3 データモデル（Codex）

- 作るファイル
  - `supabase/migrations/20261205000100_felsmata_task_model_v2.sql`（**適用しない**。追加だけ・`if not exists`・全表に RLS。既存の RLS の書き方は `20261031131806_felsmata_rls_jwt_initplan.sql` に合わせる）
    - `felsmata_projects`（`id`、`user_id`、`name`、`archived_at`）
    - `felsmata_tasks` に列を追加: `detail text`、`importance smallint`（1〜3）、`urgency smallint`（1〜3）、`project_id uuid`、`parent_task_id uuid`、`deadline_flexible boolean`、`splittable boolean default true`、`min_block_minutes smallint`、`first_step text`、`source_kind text`（`user`・`call`・`paste`・`watch`・`google_tasks`・`notion`・`calendar`・`share`）
    - `felsmata_task_sources`（`task_id`、`user_id`、`provider`、`external_id`、`container_id`、`external_url`、`linked_at`、`unique(user_id, provider, external_id)`）。解除はこの表の行を消すだけ。
    - 拡張項目を保存する RPC `felsmata_save_task_attributes(p_task_id uuid, p_attributes jsonb)`。**既存の `felsmata_save_user_task` は置き換えない**（PR #44 の版が本番に適用済みで、main から書くと巻き戻すため。§8 の未決1）。
  - `packages/felsmata-rhythm/fixtures/task-v2.json`
- 変えるファイル
  - `packages/felsmata-rhythm/src/types.ts`: `TaskItem` の末尾に `importance?`、`urgency?`、`splittable?`、`deadlineFlexible?`、`minBlockMinutes?`。3つ目のタスク型は作らない。
  - `packages/felsmata-rhythm/src/deadlines.ts`: `splittable === false` のタスクは1日に1つの連続した枠にだけ置く。入らなければ `unplacedMinutes` に出す。
  - `packages/felsmata-rhythm/src/butching.ts`: `deadlineFlexible === false` のタスクには `extend_deadline` を出さない。
  - Worker `task-context.ts`（`TASK_COLUMNS`）、`user-tasks.ts`、`validate.ts`: 新しい列の読み書きと検証。既存の保存経路を広げ、2本目の経路は作らない。
- テスト
  - rhythm: 新規 `test/task-attributes.test.ts`（分割不可が1枠に入る／入らない、締切固定で延期候補が出ない、項目なしのとき既存と同じ結果）。既存テストは無変更で通る。`fixtures/today-response.json` は変えない。
  - Worker: `test/user-tasks` 系に、新項目の検証（範囲外の値、他人の `project_id`）を追加。
- 触らない: `native/ios/**`、`project.yml`、`wrangler.toml`、`.slopguard.json`、`package.json`。

### U4 認証（Sonnet）

- 現状: Google は `GoogleSignIn` SDK で ID トークンを取り、`supabase.auth.signInWithIdToken` に渡している（`Auth/AuthService.swift`）。この流れを正とし、ブラウザーへ飛ぶ OAuth は足さない。
- やること
  - `Auth/AuthSession.swift`（新規）: 状態 `signedOut / restoring / signedIn / failed(reason)` を1つの型にまとめる。起動時の復元、更新の失敗、サインアウトをここに集める。
  - `Auth/AppleAuth.swift`（新規）: `ASAuthorizationAppleIDProvider` で ID トークンを取り、既存の `SignInNonce.swift` の nonce を使って `signInWithIdToken(provider: .apple)` に渡す。
  - セッションの保存先が Keychain であることをテストで確かめる（supabase-swift の既定の保存先を公式ドキュメントで確認し、そうでなければ Keychain の保存先を設定する）。#142 の Keychain 分はここで満たす。
  - `native/ios/project.yml`: entitlements に `com.apple.developer.applesignin: [Default]` を足す。それ以外は触らない。
- テスト: `FELSMATATests/AuthSessionTests.swift`（状態遷移、復元の失敗、サインアウト後に Worker 用トークンが残らない）、`AppleAuthTests.swift`（nonce の受け渡し。偽のプロバイダで）。既存の `GoogleSignInTests.swift` は無変更で通る。
- 触らない: `Root/SignInView.swift` の見た目（U2 の部品が入ってから S09 で作り直す）、Worker の `auth.ts`、`Shell/`、`DesignSystem/`。

### U5 文言と資料の読み込み（Gemini）

- 読む: `docs/legal/expression-guardrails.md`、`docs/design/ui-proposals-2026-12-04.md`、`feature-list.md` §1、`docs/engineering/core-design-2026-12-04.md` §6.2、`native/ios/FELSMATA/UIProposals/` の A1・A4・B3。
- 作るファイル（Swift の文字列定数だけ。ロジックは書かない）
  - `native/ios/FELSMATA/Copy/FMCopy+Collect.swift`、`FMCopy+Today.swift`、`FMCopy+Outlook.swift`、`FMCopy+Condition.swift`、`FMCopy+Me.swift`
  - 各画面 12本以内・1本16字以内。グラフと円のラベルを必ず含める（例: リズムの輪の中心「集中 のこり12分」、週の棒「入れた作業／使える時間」）。
  - 健康の文言は断定しない。§4 の禁止語を使わない。
- 触らない: `Copy/FMCopy.swift`（U2 の持ち物）、それ以外の全ファイル。
- 検査: U2 の `CopyBudgetTests` と V-SG が通ること。

## 6. ブッチング連携の API 契約案

### 6.1 現状

- FELSMATA の Worker にブッチングを呼ぶコードは無い。`rhythm/src/butching.ts` が候補（縮小・延期・辞退）を計算するだけで、フラグの裏にある。
- `apps/butchingu-bridge/life-agent.patch` は 2026-09-21 時点（FELSTUNING の頃）のブッチング側の差分。内容は `POST /v1/felstuning`、ヘッダー `X-Felstuning-Bridge` の共有キー、D1 の `life_adjustments`・`life_posting_settings`、Slack／Discord への打診、版と ETag を確かめる承認、Google Calendar の更新（`If-Match`、`sendUpdates=all`）。Google とチャットのトークンは FELSMATA 側からリクエストのたびに渡し、ブッチング側には保存しない。
- この差分が `kentoaine/butchingu` に入っているかは未確認（§8 の未決4）。
- 2つのアプリは同じ Supabase プロジェクトと共通の Auth を使う（`apps/felsmata-worker/DEPLOYMENT.md`）。利用者の ID は Supabase Auth の user id をそのまま使える。

### 6.2 認証

| 項目 | 案 |
|---|---|
| 方式 | サーバー間の HMAC 署名。`X-Felsmata-Timestamp`（秒）と `X-Felsmata-Signature: v1=<hex>`。署名対象は `timestamp + "." + method + "." + path + "." + sha256(body)` |
| 鍵 | 方向ごとに別の鍵。FELSMATA → ブッチングは `BUTCHINGU_BRIDGE_KEY`、ブッチング → FELSMATA は `FELSMATA_BRIDGE_KEY`。値は本人が両方の Worker に設定する |
| 時刻のずれ | 5分を超えたら 401 |
| 冪等 | 変更系は `Idempotency-Key`（UUID）が必須。同じキーの再送は最初の応答を返す |
| 利用者 | 本文の `userId` は Supabase Auth の user id。ブッチング側は自分の利用者表と突き合わせ、無ければ 404 |
| 本人のトークン | Google・Slack などのトークンは `approve` の本文でだけ渡す。ブッチング側は保存・ログ出力しない（現状の方針を引き継ぐ） |
| 旧経路 | `/v1/felstuning` と `X-Felstuning-Bridge` は残してよい。新しい呼び出しは `/v1/felsmata/*` だけを使う |

### 6.3 FELSMATA → ブッチング（ブッチング側に実装が要る）

| メソッド・パス | 用途 | 本文（要点） | 応答 |
|---|---|---|---|
| `POST /v1/felsmata/adjustments` | 調整の下書きを作る | `requestId`、`userId`、`kind`（`decline_event`・`reschedule_event`・`extend_deadline`・`reduce_scope`・`delegate`）、`event`（`calendarId`・`eventId`・`etag`・`start`・`end`）、`proposed`（`start`・`end`、無ければ null）、`reason`（`level`・`shortageMinutes`・`ratio`）、`destination`（`channel`: `slack`・`discord`・`email`・`calendar_only`、`target`）、`locale` | 201 `adjustmentId`、`version`、`status: "draft"`、`draftText`、`expiresAt` |
| `GET /v1/felsmata/adjustments/{id}` | 状態を読む | — | 200 `status`、`version`、`sentAt`、`failure` |
| `POST /v1/felsmata/adjustments/{id}/approve` | 本人の承認後に送信と予定変更を行う | `version`、`etag`、`approvedText`、`approvalId`、`approvedAt`、`credentials` | 202 `status: "sending"` |
| `POST /v1/felsmata/adjustments/{id}/cancel` | 取りやめ | `version` | 200 `status: "cancelled"` |

- `reason` に測定値（HRV・心拍・睡眠の数値）は入れない。入れるのは計画の量だけ。
- 状態: `draft → approved → sending → sent`。途中で `failed`・`cancelled`・`expired` に落ちる。`sent` の後は変えない。
- 送信は `approve` を受けたときだけ。下書きの作成では外部に何も出さない。

### 6.4 ブッチング → FELSMATA（今夜 FELSMATA 側に実装。デプロイしない）

| メソッド・パス | 用途 | 本文（要点） | 応答 |
|---|---|---|---|
| `POST /v1/butching/events` | 出来事の通知 | `eventId`、`type`、`occurredAt`、`userId`、`adjustmentId`、`version`、`data` | 204。`eventId` で重複を捨てる |
| `GET /v1/butching/capacity?userId=` | 余裕の要約を渡す（本人が共有に同意しているときだけ） | — | 200 `level`、`ratio`、`shortageMinutes`、`assessedAt`。同意が無ければ 403 |

| イベント `type` | 意味 | FELSMATA の動き |
|---|---|---|
| `adjustment.sent` | 相手に送った | 履歴に記録 |
| `adjustment.calendar_updated` | 予定を変えた | カレンダーを読み直し、`plan.refresh` を積む（#88 の調整後再計算） |
| `adjustment.reply_received` | 相手から返信 | 履歴に記録し、本人に通知。内容の自動解釈はしない |
| `adjustment.failed` | 送信・更新に失敗 | 本人に通知。`data.code` を表示用の文に変換 |
| `adjustment.expired` | 承認されないまま期限切れ | 下書きを閉じる |

- 再送: ブッチング側は 5xx とタイムアウトのときだけ、間隔を延ばしながら24時間まで再送する。4xx は再送しない。

### 6.5 エラー

形は共通で `{"error": {"code": "...", "message": "...", "retryable": true|false}}`。

| HTTP | code | 意味 |
|---|---|---|
| 401 | `unauthorized` | 署名なし・不一致・時刻のずれ |
| 403 | `consent_required` | 本人の共有同意が無い |
| 404 | `not_found` | 利用者または調整が無い |
| 409 | `version_conflict` | 版が古い |
| 409 | `event_changed` | 予定の ETag が変わった（既存の差分と同じ名前） |
| 422 | `validation_failed` | 本文が不正 |
| 429 | `rate_limited` | 回数の上限 |
| 502 | `upstream_failed` | Google・Slack などが失敗 |
| 504 | `upstream_timeout` | 外部が15秒以内に返らない |

### 6.6 FELSMATA 側の実装（S14）

- Worker `src/butching/`: `contract.ts`（型と検証）、`signature.ts`（署名と検証）、`client.ts`（6.3 の呼び出し）、`webhook.ts`（6.4 の受け口）、`routes.ts`（端末向け: `POST /v1/butching/requests`、`POST /v1/butching/requests/:id/approve`、`POST /v1/butching/requests/:id/cancel`、`GET /v1/butching/requests`）。
- 設定: `env.ts` に `BUTCHINGU_BASE_URL`、`BUTCHINGU_BRIDGE_KEY`、`FELSMATA_BRIDGE_KEY` の型を足す。鍵が未設定のとき、連携のルートは 503 を返し、候補の表示だけが動く。値は誰も書かない。
- マイグレーション（ファイルだけ）: `felsmata_butching_requests`（状態・版・文面・宛先）、`felsmata_approvals`（誰が・いつ・何を承認したか。#146 の高リスク承認と共用）。
- iOS `Features/Outlook/Butching/`: 候補を選ぶ → 文面を確かめる → 承認、の3段。承認の前に送信ボタンは出さない。文言は辞退を迫らない。
- テスト: `test/butching-contract.test.ts`（fetch を偽物にして 6.3 の全経路と 6.5 の全エラー）、`test/butching-signature.test.ts`、`test/butching-webhook.test.ts`（重複の `eventId`、他人の `userId`、署名なし）。契約の見本は `apps/butchingu-bridge/contract/v1.json` に置き、ブッチング側も同じ見本でテストできるようにする。
- `apps/butchingu-bridge/CONTRACT.md` に本章を清書し、`README.md` の「FELSTUNING」表記と古い手順との関係を1段落で書く。`life-agent.patch` は変えない。

## 7. 本人だけができる作業

今夜は不要。朝のレビュー後に、上から順に行う。秘密の値は secret-broker 経由で扱う。

### 7.1 Google Cloud（Google ログインと Google Tasks）

1. Google Cloud Console で、いま Google ログインに使っているプロジェクトを開く。
2. 「API とサービス」→「ライブラリ」→「Google Tasks API」→「有効にする」。
3. 「Google Auth Platform」→「データアクセス」→「スコープを追加または削除」→ `https://www.googleapis.com/auth/tasks.readonly` を追加して保存。
4. 「対象」で公開ステータスを確認する。「テスト中」なら、自分と検証する人のアカウントが「テストユーザー」にあることを確認する。
5. 「クライアント」で、iOS 用（バンドル ID `com.felsmata.app`）とウェブ用のクライアントが両方あることを確認する。作り直さない。
6. アプリで一度 Google 連携を解除して、つなぎ直す（新しい権限の同意が出る）。

### 7.2 Supabase（プロバイダ設定）

共有プロジェクト（FELSTUNING・ブッチングと共通）なので、既存の値は消さずに足す。

1. Dashboard →「Authentication」→「Sign In / Providers」→「Google」。有効であること、「Client IDs」にウェブ用と iOS 用のクライアント ID がカンマ区切りで両方入っていることを確認する。
2. 同じ画面の「Apple」を有効にし、「Client IDs」に `com.felsmata.app` を足す（アプリ内のネイティブなログインだけなら、秘密鍵の登録は不要）。
3. マイグレーションの適用は、PR #44 との関係（§8 の未決1）を決めてから。順番は「マイグレーション → Worker のデプロイ → アプリ」。逆にすると Worker が無い列を読んで失敗する。
4. 「Database」→「Backups」で、バックアップの種類と保持日数を確認する（#148）。上位の方式は課金が要るので、入れるかどうかは本人が決める。

### 7.3 Notion（インテグレーション登録）

1. <https://www.notion.so/profile/integrations> →「新しいインテグレーション」。
2. 種類は「パブリック」（OAuth を使うため）。会社名、ウェブサイト、プライバシーポリシーと利用規約の URL を入れる。
3. リダイレクト URI に `https://<本番 Worker のホスト>/v1/integrations/notion/callback` を入れる。
4. 機能は「コンテンツを読み取る」だけにする。更新・挿入・コメント・ユーザー情報は付けない。
5. 発行された OAuth クライアント ID とクライアントシークレットを、Worker の秘密 `NOTION_CLIENT_ID`・`NOTION_CLIENT_SECRET` として登録する。

### 7.4 Apple Developer

1. 「Certificates, Identifiers & Profiles」→「Identifiers」→ `com.felsmata.app` →「Sign In with Apple」にチェックして保存。
2. `com.felsmata.app.watchkitapp` を開き、「App Groups」にチェックして `group.com.felsmata.app` を割り当てる。
3. Watch のコンプリケーション用に、新しい App ID `com.felsmata.app.watchkitapp.widgets` を作り、同じ App Group を割り当てる（Xcode の自動署名で初回の実機ビルド時に作らせてもよい）。
4. Watch の録音はマイクの説明文（Info.plist）だけで動く。ポータルでの追加は不要。
5. アプリ制限（#81）を配布ビルドで使うなら、Family Controls の配布権限を申請する: <https://developer.apple.com/contact/request/family-controls-distribution>。
6. 実機での確認（Watch の録音と転送、Apple ログイン、EventKit の許可）と TestFlight 配信は本人の指示で行う。

### 7.5 Cloudflare・ブッチング・その他

1. Worker のデプロイ、秘密の登録（`NOTION_*`、`BUTCHINGU_BRIDGE_KEY`、`FELSMATA_BRIDGE_KEY`）、`BUTCHINGU_BASE_URL` の設定。
2. `kentoaine/butchingu` に §6 の契約を実装する（別の夜の作業）。同じ鍵を両方の Worker に設定する。
3. `LIFE_DEFENSE_ENABLED` を `"true"` にする時期の判断。
4. `swiftlint`・`xcodegen` が入っていなければ `brew install swiftlint xcodegen`。
5. `.slopguard.json` の `verify` に `scripts/verify.sh all` を登録するかの判断（設定ファイルの直接編集になるため、実装 AI は行わない）。
6. PR のレビューとマージ。rid → Issue 番号の置換。

## 8. 前提と未決事項

### 8.1 前提

- この計画は、ファイルを読むだけで作った。git の状態（worktree のブランチ、`feat/night-rebuild` の有無、open な PR）と、`swiftlint`・`xcodegen`・`slopguard`・Docker が入っているかは**確認していない**。最初の実装 AI が確認する。
- `requirements-v1.md` は見出しと、関係する ID の行だけを読んだ。全文は通読していない。
- 今夜の「`feat/night-rebuild` に積む／そこから分岐する」は、`AGENTS.md` の Git flow（`origin/main` から切る短命ブランチ、1作業1PR、同時2本まで）と食い違う。新しい方の本人の指示（今夜の方針）を正とした。main に入れるときの PR の切り方は朝に決める。
- `AGENTS.md` は Swift のモジュール名を FELSTUNING と書くが、`project.yml` は `PRODUCT_NAME: FELSMATA`。コードを正とする。`AGENTS.md` は今夜触らない。
- `project.yml`・`Info.plist`・`docs/engineering/user-setup-checklist.md` は同時に触らない（`AGENTS.md`）。`project.yml` を触るのは U4 → S11 → S12 → S17 の順に1つずつ。S12 と S17 の `project.yml` 変更は、`feat/night-rebuild` 上で直列に入れる。
- Google ログインは既に動く形でコードにある（`GoogleSignIn` ＋ `signInWithIdToken`）。S03 は作り直しではなく、状態の整理と Apple の追加。
- `LIFE_DEFENSE_ENABLED` が `"false"` の間、本番の応答に `lifeDefense` は付かない。S07 と S14 の画面は、付かないときに「週の負荷と今日の睡眠計画」だけを出す。確認は固定データとプレビューで行う。

### 8.2 未決（本人の判断が要る）

1. **PR #44 との関係**。設計書によると、PR #44 の4件のマイグレーションと `felsmata_save_user_task` が本番に適用済みで、main より進んでいる。PR #44 は `steps`（サブタスク）、`prerequisites`（依存）、`preferredWorkBlockMinutes` を持つ。今夜の U3 は追加だけに留め、サブタスクは `parent_task_id`（子タスクの行）で設計したが、`steps` と二重になる。PR #44 を先にマージして `steps` に寄せるか、子タスクの行に統一するか。**決まるまで、今夜のマイグレーションはどれも適用しない。**
2. **コンディションタブの位置**。「見通し」と「わたし」の間に置いた。「わたし」の右に置く場合は `AppTab` の並びを1行変えるだけ。
3. **文字起こしの場所**。端末内を既定にした。精度が足りないとき、音声を Worker に送る経路を既定にするか。
4. **`life-agent.patch` がブッチングの本体に入っているか**。入っていれば `/v1/felstuning` を残す。入っていなければ §6 の新しい経路だけにする。
5. **ブッチングの本人トークン**。現状どおり FELSMATA からリクエストごとに渡すか、ブッチング側が自分で Google・Slack につなぐか。
6. **Google Tasks の権限の審査**。`tasks.readonly` を一般公開で使うには Google の審査が要る可能性がある。当面はテストユーザーで進めてよいか。
7. **Notion の取り込み対象**。データベースの列（名称・締切・状態）の対応付けは画面で選ばせる。「完了」と見なす状態名の既定をどうするか。
8. **`max_added_lines`: 400**。作り直しの量に対して小さい。コミットを分けて守る方針だが、分けきれない場合の扱い。
9. **相談先の案内（#106）**。常設の一文を置く案にした。傾向で出す版の条件と文言は法務の確認が要る。
10. **切る線**。朝までに P1・P2 の全部は入らない見込み。§0 の切る順でよいか。
11. **余暇の下限・余白・容量係数などの初期値**（`core-design-2026-12-04.md` §9.2 の1〜6）は今夜変えない。

## 9. rid の割り当て表（120行）

| rid | ステップ | rid | ステップ | rid | ステップ | rid | ステップ |
|---|---|---|---|---|---|---|---|
| #53 | S03 | #81 | S17 | #109 | S10 | #142 | S09 |
| #54 | S18 | #82 | S21 | #110 | S10 | #143 | S09 |
| #55 | S18 | #83 | S16 | #111 | S10 | #144 | S09 |
| #56 | S18 | #84 | S21 | #112 | S17 | #145 | S09 |
| #57 | S18 | #85 | S07 | #113 | S17 | #146 | S09 |
| #58 | S05 | #86 | S07 | #114 | S08 | #147 | S12 |
| #59 | S05 | #87 | S16 | #115 | S07 | #148 | S09 |
| #60 | S12 | #88 | S14 | #116 | S19 | #149 | S20 |
| #61 | S15 | #89 | S14 | #117 | S19 | #150 | S17 |
| #62 | S15 | #90 | S16 | #118 | S19 | #151 | S20 |
| #63 | S15 | #91 | S16 | #119 | S19 | #152 | S17 |
| #64 | S15 | #92 | S16 | #120 | S08 | #153 | S21 |
| #65 | S04 | #93 | S14 | #121 | S05 | #154 | S06 |
| #66 | S04 | #94 | S14 | #122 | S06 | #155 | S06 |
| #67 | S15 | #95 | S16 | #123 | S06 | #156 | S06 |
| #68 | S04 | #96 | S16 | #124 | S02 | #157 | S17 |
| #69 | S05 | #97 | S21 | #125 | S11 | #158 | S17 |
| #70 | S04 | #98 | S21 | #126 | S11 | #159 | S12 |
| #71 | S15 | #99 | S08 | #127 | S11 | #160 | S17 |
| #72 | S15 | #100 | S08 | #128 | S13 | #161 | S12 |
| #73 | S15 | #101 | S08 | #129 | S13 | #162 | S12 |
| #74 | S15 | #102 | S08 | #130 | S13 | #163 | S12 |
| #75 | S15 | #103 | S19 | #131 | S13 | #164 | S09 |
| #76 | S15 | #104 | S19 | #132 | S13 | #165 | S09 |
| #77 | S06 | #105 | S19 | #133 | S13 | #166 | S17 |
| #78 | S06 | #106 | S08 | #134 | S13 | #167 | S09 |
| #79 | S06 | #107 | S21 | #135 | S13 | #168 | S09 |
| #80 | S17 | #108 | S21 | #136 | S13 | #169 | S20 |
| — | — | — | — | #137 | S17 | #170 | S20 |
| — | — | — | — | #138 | S20 | #171 | S21 |
| — | — | — | — | #139 | S20 | #172 | S21 |
| — | — | — | — | #140 | S21 | — | — |
| — | — | — | — | #141 | S20 | — | — |

ステップごとの件数: S02 1、S03 1、S04 4、S05 4、S06 8、S07 3、S08 7、S09 10、S10 3、S11 3、S12 6、S13 9、S14 4、S15 11、S16 7、S17 11、S18 4、S19 7、S20 7、S21 10（合計120）。S01 は道具の整備で、対応する rid は無い。
