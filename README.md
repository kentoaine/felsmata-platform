# FELSMATA とブッチング

FELSMATA で個人の予定とタスクを組み立て、ブッチングでチームの作業を調整します。両方のアプリが同じ API とデータベースを使います。

| 開発対象 | 入り口 | 主な実装 |
|---|---|---|
| FELSMATA | [iOS と Apple Watch](apps/felsmata/README.md) | SwiftUI、予定、タスク、コンディション、通話 |
| ブッチング | [Web](apps/butchingu/README.md) | React、Vite、グループ、タスク、会議、共有設定 |
| 共有機能 | [バックエンド](backend/README.md) | Cloudflare Workers、Supabase、計画ロジック、MCP |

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

`run` の各操作は、実行の前にこの Mac で動く LLM の審査を受けます。既定の送り先は `http://127.0.0.1:8000/v1/chat/completions` のモデル `local-qwen` で、`FELSMATA_LLM_URL` と `FELSMATA_LLM_MODEL` で変えられます。審査は推論を切って送り、1回 180 秒で打ち切ります。応答が無い、形が合わない、拒否されたときは実行しません。理由は監査ログ（`~/.local/state/felsmata-ops/audit.jsonl`）に残ります。[専用の審査 LLM](ops/llm/manage.sh) を立てる場合は 8001 番で待ち受けるので、`FELSMATA_LLM_URL=http://127.0.0.1:8001/v1/chat/completions` と `FELSMATA_LLM_MODEL=local-guard` を指定します。
