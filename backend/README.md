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

`backend` から実行します。DB テストには PostgreSQL の `initdb`、`pg_ctl`、`psql` と、同じメジャーバージョン向けの `dblink`、`pgvector` が必要です。

```sh
(cd rhythm && npm ci && npm run lint && npm run typecheck && npm test)
(cd api && npm ci && npm run lint && npm run typecheck && npm test)
python3 -m unittest discover -s agent
sh supabase/tests/run.sh
```

API の利用者別アクセスは認証と DB のポリシーで制限します。チームへの共有は同意した範囲を守り、実測値を含めません。接続設定の例には実際の秘密値を入れず、デプロイと検証を分けてください。

## FELSMATA の記憶検索

本人の `Db` で [relatedTaskMemories](api/src/memory-search.ts) に未完了・Inbox のタスク ID を優先順で渡します。`await relatedTaskMemories(db, [task.id], { limit: 5 })` は承認済みの長期記憶を `MemoryRow[]` で返します。最大8タスクから各1位、各2位の順に重複を除き、全体で最大16件です。検索は本人の AI 同意を確認します。結び付けのないタスクには同じ RPC で類似順、ベクトルがなければ新着順を使います。500ms の期限切れや取得失敗では空配列を返し、通話は取得済みの直近の記憶を使います。通話では許可された予定名のハッシュも最大8件渡します。初めての予定名は裏で埋め込み、次回以降に利用できます。

1. Supabase の `extensions` スキーマで `vector` 拡張を有効にし、`20261220000400` から `20261220000403` を順に適用してから Worker を更新します。先頭の移行でも拡張を作成します。表の型変更中は書き込みを待たせるため、低負荷時に実施します。既存の有効な記憶・予定のベクトルは `vector(1536)` に変換します。旧検索 RPC は廃止します。
2. 本番利用前に、Sarashina に送るタスクのゴールと OpenAI による関連度の採点が同意の説明に含まれることを確認します。処理には `ai-v2` の同意日時と Worker の `SUPABASE_SERVICE_ROLE_KEY`、`SARASHINA_API_KEY`、採点には `OPENAI_API_KEY` と `OPENAI_MODEL` が必要です。本人の取り消しや原文の変更後は処理中だった結果を採用しません。
3. DB は本文を複製せず、未計算の長期記憶（場所・時間・進め方・事実）と未完了・Inbox のタスクを登録します。保存後の `waitUntil` と15分ごとの cron が、記憶は本文、タスクは題名とゴールを1件ずつ埋め込みます。送信対象外の文は除外し、通信失敗や中断は2分後から再取得できます。予定名も含め、DB で直近60秒に合計60件まで予約します。移行時の不足分も同じ経路で順次埋まります。
4. 本人・モデルで絞ってコサイン距離の小さい12件を選びます。1人あたり数百件を想定し、全件を正確に比較します。採点には構造化した点数を返せる既存の `askStructured` を使い、候補が変わったタスクにつき1回のリクエストにまとめます。0点を除いた上位5件を `fm_task_memory_links` に保存します。`fm_task_embeddings` の `user_id,task_id,model,embedding,updated_at,ranked_at` は本人として列を指定して読めます。

本人の認証付きで `GET /v1/memories/search-status` を呼びます。入力は不要です。`memoryCount` と `embeddedMemoryCount` は長期記憶の総数と埋め込み済み件数、`taskCount` と `embeddedTaskCount` は未完了・Inbox の同じ件数です。`lastEmbeddedAt` は最後の埋め込み、`lastCalculatedAt` は最後の採点の日時です。`tasks` は `taskId`、`linkCount`、`lastCalculatedAt` の配列です。未計算の日時は `null` です。送信対象外の文も総数に含めるので、埋め込み済み件数と差が残ることがあります。採点済みで全件0点の場合は結び付けが0件でも採点日時が残ります。

### 架空データでの評価

`backend` で `FM_MEMORY_BENCHMARK=1 sh supabase/tests/run.sh` を実行すると、長期記憶300件で1・8タスクの類似検索と8タスクの保存結果の読み出しを比較します。最初の3回を除く30回の中央値と95パーセンタイルを出します。`api` の `npm test -- memory-evaluation` は記憶30件・タスク10件の埋め込みと採点を差し替えて順位を検査します。実モデルの精度は次の手順で別に測ります。

以下は `backend/api` から実行します。CLI 自体は通信せず、架空データだけを使って Secret Broker の `http_request` 用の JSON を1行1件で作ります。鍵はプレースホルダーのままにし、実行する対話の `conversation_id` を各行に加えてください。承認待ちは同じ依頼の結果を待ち、拒否・403・応答の欠落時はその段階で中止します。ファイルには成功した HTTP 応答の JSON 本文だけを依頼順に1行ずつ保存し、ヘッダーや Broker の応答全体を入れません。

```sh
work=$(mktemp -d /private/tmp/fm-memory-eval.XXXXXX)
node_modules/.bin/vite-node --config vitest.config.ts test/memory-evaluation-cli.ts embeddings > "$work/embeddings.jsonl"
```

Sarashina に40件を順番に送り、`$work/vectors.jsonl` に保存します。日本国内から、同じ鍵の他の利用分も含めて60件/分以内で実行します。

```sh
node_modules/.bin/vite-node --config vitest.config.ts test/memory-evaluation-cli.ts scores < "$work/vectors.jsonl" > "$work/scores.jsonl"
```

次に OpenAI に10件を送り、`$work/ratings.jsonl` に保存します。次のコマンドで各タスクの上位5件の番号、Recall@5、nDCG@5 と全体平均を確認します。正解は[各組](api/test/memory-evaluation.ts)の先頭2件で、利得は順に3と1です。3件目は題材だけが似た例です。

```sh
cat "$work/vectors.jsonl" "$work/ratings.jsonl" | node_modules/.bin/vite-node --config vitest.config.ts test/memory-evaluation-cli.ts report
```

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

## FELSMATA のタスク候補

接続した AI エージェントが本人の許可した範囲で用件を探し、MCP の `propose_tasks` に `candidates` を1〜10件渡します。各候補の `title` は120字以内、`origin` は出どころの `kind`（`mail` / `chat` / `calendar` / `document` / `other`）と `label`（80字以内）が必須です。`origin.excerpt`（300字以内）、`origin.url`（HTTPS）、`due_at`（オフセット付き）、`reference`（200字以内）は省略できます。同じ用件には同じ参照を使います。

`results` は入力順で、`status` が `created` または `duplicate` ならタスクの `id` が付きます。`limit` と `invalid` には ID が付きません。定期実行で提案できます。`add_task` は本人が会話で直接頼んだときだけ使い、両方合わせて本人ごとに直近24時間で20件まで作れます。

本人の `GET /v1/tasks` と `GET /v1/tasks/:id` では、`source: "mcp"` の候補に任意の `origin` が付きます。参照は返しません。本人が `PATCH /v1/tasks/:id` で `{"status":"open"}` を送るまで Inbox に留まります。

重複は本人と接続元ごとの参照、本人の未完了・Inbox の題名で照合します。AI 同意と鍵が有効な場合に限り、送信可能な題名を Sarashina の問いのキャッシュで比較します。出どころは送信しません。埋め込みのない組は文字の重なりで比較します。外部接続を差し替えた検査は `api` で `npm test -- mcp-proposals memory-search`、DB の権限・競合の検査は上の `sh supabase/tests/run.sh` で実行できます。

## 場所の扱い

場所は種類（`home` / `work` / `away` / `other`）と本人が付けた短い名前（例 図書館）だけを受け取ります。座標は端末から出しません。計画の入力（`POST /v1/plan/today`、`POST /v1/calls`）は、予定ごとの `place` と、空き時間にいる場所の `places` を任意で受け取ります。場所の記憶（向く・向かない × 負荷）は時間帯の記憶と同じ帯として配置に効かせ、置いた集中に `where` を付けます。場所が届かないときの案は変わりません。

集中の記録（`POST /v1/focus-sessions`）は始めたときの `place` を任意で受け取り、最初に届いた場所だけを残します。置いた集中の場所は配置の記録にも残し、直近28計画日で1か所8件・4日以上あり、ほかの場所よりやれた割合が 0.20 以上高い・低い場所を、重い行動の置き場所にだけ返します。本人の記憶が当たる場所では記憶を優先します。

端末が着いた・離れた・予定が終わったときは `POST /v1/place-suggestions` に、いまの場所と次の予定の開始（任意）を送ります。合意した開始時刻、締切の近さ、場所の記憶、場所の実績の順に行動を1つ選び、通知の文面（数字つきの事実と行動1つ）を返します。寝る前・集中中・1計画日3回目以降・断られて2時間以内・同じ場所で30分以内の繰り返し・次の予定まで25分未満のときは出さず、理由の種類だけを返します。本人の応答は `PATCH /v1/place-suggestions/:id` で1回だけ記録します。通知を出すのは端末です。
