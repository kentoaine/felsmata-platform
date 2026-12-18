# 共有バックエンド

| ディレクトリ | 役割 |
|---|---|
| [api](api/) | Hono と Cloudflare Workers で認証、タスク、チーム共有、通話のスケジュール、MCP を扱う |
| [rhythm](rhythm/README.md) | 予定と生活時間を考慮してタスクや休息の候補を計算する |
| [supabase](supabase/) | マイグレーションと行レベルセキュリティのテストを管理する |
| [agent](agent/) | 通話エージェントの指示文と設定処理を管理する |

通話エージェントの LLM は OpenAI の `gpt-6.1-terra` を主モデルとし、予備に `gpt-6.1-sol`、`gpt-6-luna` をこの順で指定します。
作成・更新後に設定を読み直し、主モデル、予備モデル、切り替え順のいずれかが指定と異なれば処理を止めます。

## ローカル検証

`backend` から実行します。DB テストには PostgreSQL の `initdb`、`pg_ctl`、`psql` が必要です。

```sh
(cd rhythm && npm ci && npm run lint && npm run typecheck && npm test)
(cd api && npm ci && npm run lint && npm run typecheck && npm test)
python3 -m unittest discover -s agent
sh supabase/tests/run.sh
```

API の利用者別アクセスは認証と DB のポリシーで制限します。チームへの共有は同意した範囲を守り、実測値を含めません。接続設定の例には実際の秘密値を入れず、デプロイと検証を分けてください。

## ブッチングの無理ぽ

判定には `TYPESAFE_API_KEY` を使います。本人の判定への同意と今日の段階が必要です。判定できない場合や判定が許さない場合も、本人が書いてコピーできます。

文面の生成は `MURIPO_SARASHINA_ENABLED` の初期値が `"false"` です。判定が許すときだけ、固定のひな形を返します。`"true"` の場合も、生成への同意と `SARASHINA_API_KEY` がそろうまで Sarashina を呼びません。通話用の埋め込みにはこの設定を使いません。

判定と生成の分岐は `api` で `npm test -- muripo` を実行すると、外部に接続せずに検証できます。
