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

文面の生成は `MURIPO_SARASHINA_ENABLED` が `"true"` のときに Sarashina を使います。本番の設定は `"true"` です。生成への同意と `SARASHINA_API_KEY` がそろうまでは Sarashina を呼ばず、判定が許すときだけ固定のひな形を返します。`"false"` にすると常にひな形です。通話用の埋め込みにはこの設定を使いません。

判定と生成の分岐は `api` で `npm test -- muripo` を実行すると、外部に接続せずに検証できます。

## ブッチングのチームへの自動通知

共有設定で本人がチームごとに投稿先と固定文を確認し、通知の判定に段階を使うことに同意すると有効になります。無理ぽの同意は使いません。接続先や共有範囲が変わると、再確認するまで止まります。

既存の定期処理が `TIME_ZONE` の8時から21時の直前まで、15分ごとに対象を確認します。Worker に `SUPABASE_SERVICE_ROLE_KEY`、`TYPESAFE_API_KEY`、使うコネクタの設定が必要です。当日の総合が低く、直前7日間に3日以上の記録があり、Jev が許可した場合だけ投稿します。判定と投稿は同日にやり直しません。

`api` で `npm test -- notices` を実行すると外部に投稿せずに検証できます。同意の失効や同時実行を含む DB の検証には上の `sh supabase/tests/run.sh` を使います。

## FELSMATA のタスク候補

接続した AI エージェントが本人の許可した範囲で用件を探し、MCP の `propose_tasks` に `candidates` を1〜10件渡します。各候補の `title` は120字以内、`origin` は出どころの `kind`（`mail` / `chat` / `calendar` / `document` / `other`）と `label`（80字以内）が必須です。`origin.excerpt`（300字以内）、`origin.url`（HTTPS）、`due_at`（オフセット付き）、`reference`（200字以内）は省略できます。同じ用件には同じ参照を使います。

`results` は入力順で、`status` が `created` または `duplicate` ならタスクの `id` が付きます。`limit` と `invalid` には ID が付きません。定期実行で提案できます。`add_task` は本人が会話で直接頼んだときだけ使い、両方合わせて本人ごとに直近24時間で20件まで作れます。

本人の `GET /v1/tasks` と `GET /v1/tasks/:id` では、`source: "mcp"` の候補に任意の `origin` が付きます。参照は返しません。本人が `PATCH /v1/tasks/:id` で `{"status":"open"}` を送るまで Inbox に留まります。

重複は本人と接続元ごとの参照、本人の未完了・Inbox の題名で照合します。AI 同意と鍵が有効な場合に限り、送信可能な題名を Sarashina の問いのキャッシュで比較します。出どころは送信しません。埋め込みのない組は文字の重なりで比較します。外部接続を差し替えた検査は `api` で `npm test -- mcp-proposals memory-search`、DB の権限・競合の検査は上の `sh supabase/tests/run.sh` で実行できます。

## FELSMATA の下調べ

接続時の確認画面で「下調べを許可する」を選んだ接続だけが対象です。以前の接続では無効です。変更するときはアプリで接続を取り消してつなぎ直します。本人の `GET /v1/mcp/connections` の各接続に `prep_enabled` が付きます。

- MCP の `list_tasks` は未完了タスクの `goal` と、木を上からたどった最初の未完了行動 `next_action`（`{id,title}`、なければ `null`）を返します。許可した接続には `origin` と `preps` も返します。ほかの許可済み接続が保存した下調べも読めます。生活の記憶、位置や健康の数値は渡しません。
- `save_prep` に `task_id`、`summary`（1〜1200字）と任意の `links`（`{title,url}` を5件まで。題名は1〜80字、URL は HTTPS）を渡します。未完了の行動を指定する場合は `node_id` を添えます。省略または `null` はタスク全体です。同じ対象は最新の1件に置き換え、リンクの省略は空配列になります。候補とは別に、本人の全接続で直近24時間に上書きも合わせて20回まで保存できます。
- 成功時の `structuredContent` は `{status:"saved",task_id,node_id,updated_at}` です。未許可は `consent_required`、対象外は `not_found`、上限は `limit`、DB での検査違反は `invalid` を `status` に返します。これらとツールの引数違反（`invalid_arguments`）は `isError: true` です。
- 本人用のタスク一覧・詳細と許可済みの `list_tasks` の `preps` は `{node_id,summary,links,updated_at}` の配列です。タスク全体の下調べは `DELETE /v1/tasks/:id/prep`、行動の下調べは `DELETE /v1/tasks/:id/prep/:nodeId` で本人が削除できます。成功は204、対象がない場合は404です。保存・削除は `list_tasks` の `updated_since` に反映し、予定やタスク編集用の更新時刻は変えません。
- 外部由来の要点・抜粋・資料名は平文として扱います。下調べの保存では資料を取得せず、チーム共有や計画・分解・通話の入力にも使いません。

外部接続を差し替えた検査は `api` で `npm test -- mcp`、実際の SQL での許可・削除・上限の検査は上の `sh supabase/tests/run.sh` で実行できます。
