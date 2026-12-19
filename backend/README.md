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

## タスクの分解に渡す本人の文脈

本人が外部の AI への送信に同意しているときだけ、分解の入力に `context` を足します。同意が無い、または 3 秒以内に取れないときは、題名・ゴール・種類・量・工程表だけで分解します。

| 項目 | 中身 | 上限 |
|---|---|---|
| `memories` | 本人が承認した進め方（way）と事実（fact）。`SARASHINA_API_KEY` があり題名を送れるときは題名との類似順、そうでなければ進め方を先にして新しい順 | 5 件、各 200 文字 |
| `past` | 同じ種類か題名の近い完了済みタスクの、本人が一つずつ完了にした行動（`did`）、本人が足した・直した節（`own`）、本人が外した行動（`removed`） | 2 件 |
| `category` | タスクの区分の名前 | 1 件 |
| `excerpt` | 取り込み元が渡した出どころの抜粋 | 400 文字 |
| `answers` | 同じ種類の別のタスクで、本人が選択式の質問に答えた内容 | 4 件 |

場所と時間帯の好みは配置に使うもので、分解には渡しません。健康・位置・作業時間の見積もりに触れる文は除きます。

`api` で `npm test -- decomposition-eval` を実行すると、架空のタスク 8 件について文脈なし・ありで OpenAI に送る本文を比べます。`DECOMPOSITION_EVAL_DIR=<出力先>` を付けると、Chat Completions にそのまま送れる JSON（`NN-<名前>.without.json` と `.with.json`）と差分の一覧（`context-diff.md`）を書き出します。外部には接続しません。

## タスクの分解で確かめる選択式の質問

分解のとき、答えによって木が大きく変わる点があれば、モデルが選択式の質問を最大 2 つ（各 2〜4 択）返します。木は最善の推測で先に完成させ、質問は `fm_task_questions` に保存します。ゴール・締切・かかる時間・体調を聞く質問、開いた質問、長すぎる質問は保存しません。質問を作るのは 1 つのタスクにつき 1 回だけです。

- タスクを返す API は、未回答の質問を `fm_task_questions`（`id`、`question`、`options`、`position`）に含めます。
- `POST /v1/tasks/:id/questions/:questionId/answer` に `{ "option": 番号 }`、`{ "text": "短い自由文" }`、`{ "dismiss": true }` のどれかを送ります。答えると、確定済みの節を保ったまま答えを入力（`answers`）に渡して分け直します。体調や所要時間に触れる自由文は `422 invalid_answer` で保存しません。
- 通話では、`POST /v1/calls` と `POST /v1/calls/:id/finish` に `supportsTaskQuestions: true` を付けた版にだけ、今日の案にあるタスクの質問を 1 件、朝の通話と本人からの通話の目標に載せます。本人が答えたら確認項目（`plan`、`detail.questionAnswer`）にし、本人が承認したときに質問を閉じて分け直します。

反映は、マイグレーション（`fm_task_questions`）を Worker より先に当てます。タスクの一覧がこの表を読むためです。

`api` で `npm test -- questions` を実行すると、外部に接続せずに検証できます。

## ブッチングの無理ぽ

判定には `TYPESAFE_API_KEY` を使います。本人の判定への同意と今日の段階が必要です。判定できない場合や判定が許さない場合も、本人が書いてコピーできます。

文面の生成は `MURIPO_SARASHINA_ENABLED` が `"true"` のときに Sarashina を使います。本番の設定は `"true"` です。生成への同意と `SARASHINA_API_KEY` がそろうまでは Sarashina を呼ばず、判定が許すときだけ固定のひな形を返します。`"false"` にすると常にひな形です。通話用の埋め込みにはこの設定を使いません。

判定と生成の分岐は `api` で `npm test -- muripo` を実行すると、外部に接続せずに検証できます。

## ブッチングのチームへの自動通知

共有設定で本人がチームごとに投稿先と固定文を確認し、通知の判定に段階を使うことに同意すると有効になります。無理ぽの同意は使いません。接続先や共有範囲が変わると、再確認するまで止まります。

既存の定期処理が `TIME_ZONE` の8時から21時の直前まで、15分ごとに対象を確認します。Worker に `SUPABASE_SERVICE_ROLE_KEY`、`TYPESAFE_API_KEY`、使うコネクタの設定が必要です。当日の総合が低く、直前7日間に3日以上の記録があり、Jev が許可した場合だけ投稿します。判定と投稿は同日にやり直しません。

`api` で `npm test -- notices` を実行すると外部に投稿せずに検証できます。同意の失効や同時実行を含む DB の検証には上の `sh supabase/tests/run.sh` を使います。
