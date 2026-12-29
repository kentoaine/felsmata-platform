# FELSMATA とブッチング

FELSMATA で個人の予定とタスクを組み立て、ブッチングでチームの作業を調整します。両方のアプリが同じ API とデータベースを使います。

| 開発対象 | 入り口 | 主な実装 |
|---|---|---|
| FELSMATA | [iOS と Apple Watch](apps/felsmata/README.md) | Swift、SwiftUI、Observation、GRDB / SQLite、XcodeGen |
| ブッチング | [Web](apps/butchingu/README.md) | TypeScript、React、React Router、Vite、Supabase JS |
| 共有機能 | [バックエンド](backend/README.md) | TypeScript、Hono、Zod、Cloudflare Workers / Durable Objects、Supabase / PostgreSQL |

## 機能から実装を探す

画面、通信、型はその機能のフォルダから探します。テストは同じ機能名で [iOS](apps/felsmata/ios/FELSMATATests/)、[Web](apps/butchingu/web/test/)、[API](backend/api/test/) に置きます。

| 変更したい機能 | アプリ | API と計算処理 |
|---|---|---|
| 個人のタスク、行動の分解 | [iOS Tasks](apps/felsmata/ios/FELSMATA/Tasks/)・[Web の個人タスク](apps/butchingu/web/src/tasks/MyFelsmataTasks.tsx) | [tasks](backend/api/src/tasks/)・[タスクの受付](backend/api/src/routes/tasks.ts) |
| 今日の表示、計画の再計算 | [Today](apps/felsmata/ios/FELSMATA/Today/)・[Planning](apps/felsmata/ios/FELSMATA/Planning/)・[確認待ち](apps/felsmata/ios/FELSMATA/Inbox/) | [planning](backend/api/src/planning/)・[計算エンジン](backend/rhythm/README.md) |
| 通話、着信、終話後の確認 | [Calls](apps/felsmata/ios/FELSMATA/Calls/)・[Watch の取り込み](apps/felsmata/ios/FELSMATA/Capture/) | [会話](backend/api/src/calls/brain/)・[着信](backend/api/src/calls/scheduling/)・[確認と保存](backend/api/src/calls/review/)・[音声設定](backend/agent/) |
| コンディションと共有範囲 | [Health](apps/felsmata/ios/FELSMATA/Health/)・[Web の状態](apps/butchingu/web/src/conditions/)・[共有設定](apps/butchingu/web/src/settings/) | [共有の受付](backend/api/src/routes/group-shares.ts)・[公開範囲の判定](backend/api/src/groups/group-conditions.ts) |
| チーム、依頼、会議 | [iOS Teams](apps/felsmata/ios/FELSMATA/Teams/)・[Web teams](apps/butchingu/web/src/teams/)・[tasks](apps/butchingu/web/src/tasks/)・[meetings](apps/butchingu/web/src/meetings/) | [groups](backend/api/src/groups/)・[会議の受付](backend/api/src/routes/group-meetings.ts) |
| 記憶、外部 AI、サービス連携 | [Memory](apps/felsmata/ios/FELSMATA/Memory/)・[Agents](apps/felsmata/ios/FELSMATA/Agents/)・[Web の連携](apps/butchingu/web/src/connectors/) | [memory](backend/api/src/memory/)・[AI 送信](backend/api/src/ai/)・[MCP](backend/api/src/mcp/)・[connectors](backend/api/src/connectors/) |

### 起動と機能のつなぎ方

- iOS は [エントリーポイント](apps/felsmata/ios/FELSMATA/App/FELSMATAApp.swift)、[サインインと状態](apps/felsmata/ios/FELSMATA/App/AppModel.swift)、[画面遷移](apps/felsmata/ios/FELSMATA/App/AppRoot.swift) に分かれます。[Data](apps/felsmata/ios/FELSMATA/Data/) に通信と保存の共通処理、[UI](apps/felsmata/ios/FELSMATA/UI/) に共通部品があります。ファイルを追加・移動したら [project.yml](apps/felsmata/ios/project.yml) のある場所で `xcodegen generate` を実行します。
- Web は [main.tsx](apps/butchingu/web/src/main.tsx) から [TeamShell](apps/butchingu/web/src/TeamShell.tsx) が画面を選びます。通信は [api.ts](apps/butchingu/web/src/api.ts)、日付の切り替えは [day.ts](apps/butchingu/web/src/day.ts)、CSS の読み込み順は [styles.css](apps/butchingu/web/src/styles.css) で確認できます。
- API は [index.ts](backend/api/src/index.ts) が [routes](backend/api/src/routes/) を登録します。HTTP の入力検証と応答はルート、複数のルートで使う処理は機能別のフォルダに置きます。DB の変更は [マイグレーション](backend/supabase/migrations/) と [権限テスト](backend/supabase/tests/) を一緒に確認します。

タスクだけを検査する場合、Web と API は各アプリのディレクトリで `npm test -- test/tasks/` を実行します。iOS は Xcode の FELSMATA スキームで [Tasks のテスト](apps/felsmata/ios/FELSMATATests/Tasks/) を選びます。機能をまたぐ変更では各開発手順の全件検査も実行します。

## 開発時の確認

iOS のビルド・単体テスト・画面操作は [Grok Build のマージ前 QA](scripts/grok-qa/README.md) に任せます。T3 では `node scripts/grok-qa/inbox.mjs` で未解決 Issue と PR を一覧し、末尾に PR 番号を付けてコメントと現在のコミットの報告を確認します。

[開発ルール](AGENTS.md) を読み、対象のディレクトリでテストします。リポジトリ直下では以下を実行できます。

```sh
node --test scripts/*.test.mjs
node scripts/check-repository-content.mjs
node scripts/check-no-copied-prototypes.mjs
node scripts/check-ios-db-errors.mjs
node scripts/check-swift-file-length.mjs
node scripts/check-theme-tokens.mjs
```

アプリの実装、テスト、動作に必要なリソース、設定例と開発手順を管理します。個人の記録、事業資料、過去の要件、試作、録画は持ち込まないでください。Issue や PR の再現例にも架空のデータを使います。

## 配信の入口

リポジトリ直下で `node ops/cli.mjs catalog check` を実行すると、[登録項目の定義](ops/secrets/catalog.json) とアプリの設定を照合できます。`node ops/cli.mjs vault status` は鍵の登録有無だけを表示します。どちらも配信は行いません。

本番への反映が承認された場合は、[配信用 CLI](ops/cli.mjs) で対象の操作を選びます。`node ops/cli.mjs run deploy:backend` は DB・API・Web をまとめて更新します。

通話の頭脳（Custom LLM）は 3 つの操作で登録します。`node ops/cli.mjs vault generate CALL_BRAIN_SECRET` で共有の鍵を作り、`run secrets:sync-worker --only CALL_BRAIN_SECRET` で API に、`run agent:sync-call-brain` で ElevenLabs に渡します。最後の操作は 2 回の審査を受けます。まず ElevenLabs の一覧を読み取り、秘密 `felsmata-call-brain`、検査済みの案を渡す道具 `note_item`、通常・短い通話のエージェントが登録済みかを調べます。次に、その 4 つの対象ごとに、送る書き込み（`POST` か `PATCH` と宛先）を審査に示し、承認された書き込みだけを実行します。道具は無いときだけ作り、あるときは書きません。実行時の一覧が審査のときと違えば、その書き込みをせずに止まります。途中で止まっても、同じ操作をやり直せば残りがそろいます。返ってきた 2 つの ID を [wrangler.toml](backend/api/wrangler.toml) の `ELEVENLABS_CALL_BRAIN_AGENT_ID` と `ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID` に書いて API を反映します。ID が一致していれば、結果の `configured` が `true` になります。

`run` の各操作は、実行の前にこの Mac で動く LLM の審査を受けます。既定の送り先は `http://127.0.0.1:8000/v1/chat/completions` のモデル `local-qwen` で、`FELSMATA_LLM_URL` と `FELSMATA_LLM_MODEL` で変えられます。審査は推論を切って送り、1回 180 秒で打ち切ります。応答が無い、形が合わない、拒否されたときは実行しません。理由は監査ログ（`~/.local/state/felsmata-ops/audit.jsonl`）に残ります。[専用の審査 LLM](ops/llm/manage.sh) を立てる場合は 8001 番で待ち受けるので、`FELSMATA_LLM_URL=http://127.0.0.1:8001/v1/chat/completions` と `FELSMATA_LLM_MODEL=local-guard` を指定します。
