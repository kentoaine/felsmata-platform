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

## FELSMATA の DB と Worker の更新順

先に DB を更新し、その後すぐに Worker を更新します。タスク一覧が質問・出どころの両方を読み、記憶検索の RPC も入れ替わります。PostgreSQL 18 と同じバージョン向けの pgvector を用意し、`extensions` スキーマで `vector` を使えるようにします。移行時に拡張を作成し、記憶と予定名の有効なベクトルを `vector(1536)` に変換します。型変更中は書き込みを待たせるため、低負荷時に実施します。

| マイグレーションの適用順 | 内容 |
|---|---|
| `20261220000100` → `20261220000301` | MCP の Inbox・出どころ・作成枠、選択式の質問 |
| `20261220000400` → `20261220000401` → `20261220000402` → `20261220000403` | pgvector への移行、埋め込みと共通の送信枠、採点、関連記憶と処理状況の読み出し |
| `20261220000404` → `20261220000405` | 保存済みベクトルを使う題名の照合、MCP の提案 |
| `20261220000501` → `20261220000502` | 場所ごとの実績、提案と応答の記録 |
| `20261223000100` → `20261223000101` → `20261223000102` | 行動の大きさ、集中の予定分数、行動ごとの実績の読み出し |
| `20261223000200` → `20261223000201` → `20261223000202` → `20261223000203` | 接続の範囲 `context`、確認待ちの前提、タスクの下準備、文章の取り込み |
| `20261223000300` → `20261223000301` → `20261223000302` | 行動への返事、配置と見通しの一括記録、MCP が読む時間割と下準備の候補 |
| `20261223000400` → `20261223000401` → `20261223000402` | 自動着信の許可、計画を変える質問の回答、通話後の承認 |
| `20261223000403` → `20261223000404` | 本人が依頼した下準備、180分までの集中記録 |
| `20261225000100` → `20261225000200` | ブッチングの本人による出欠と未割当タスクの依頼・返答 |
| `20261225000300` → `20261225000301` → `20261225000400` | 行動の途中進捗、予定の残り分数、一歩に絞った下準備 |
| `20261225000500` → `20261225000600` → `20261225000700` | 下準備の依頼と取消、通話後の進捗承認、期限のない行動の実績 |

本番利用前に、タスクの題名・ゴールや予定名、MCP の候補と既存の題名を Sarashina に送ること、OpenAI による関連度の採点と分解への文脈の追加、貼り付け・共有した文章の整理が同意の説明に含まれることを確認します。処理には `ai-v2` の同意と日時が必要です。Worker には埋め込み用の `SUPABASE_SERVICE_ROLE_KEY` と `SARASHINA_API_KEY`、採点用の `OPENAI_API_KEY` と `OPENAI_MODEL` を設定します。

## FELSMATA の記憶検索

本人の `Db` で [relatedTaskMemories](api/src/memory-search.ts) に未完了・Inbox のタスク ID を優先順で渡します。`await relatedTaskMemories(db, [task.id], { limit: 5 })` は、AI 同意を確認した上で承認済みの長期記憶を返します。最大8タスクから各1位、各2位の順に重複を除き、全体で最大16件です。保存済みの結び付けがなければ同じ RPC で類似順に選び、比較できなければ新着順を使います。500ms の期限切れや取得失敗では空配列を返します。

通話では許可された予定名のハッシュも最大8件渡し、検索に失敗したときは取得済みの直近の記憶を使います。初めての予定名は裏で埋め込み、次回以降に利用できます。分解では対象の記憶を進め方と事実に絞ります。

1. DB は本文を複製せず、未計算の長期記憶（場所・時間・進め方・事実）と未完了・Inbox のタスクを登録します。保存後の `waitUntil` と15分ごとの cron が、記憶は本文、タスクは題名とゴールを1件ずつ埋め込みます。送信対象外の文は除外し、通信失敗や中断は2分後から再取得できます。本人の同意取り消しや原文変更後は処理中だった結果を採用しません。
2. 記憶・タスク・予定名・MCP の提案で、全利用者を通じて直近60秒に合計60件までの送信枠を共有します。予定名と提案はキャッシュにない分だけ最大8件ずつ DB で予約します。予約できた件数だけを送信し、枠がなければ新たな埋め込みを呼びません。移行時の不足分も同じ枠で順次埋まります。
3. 本人・モデルで絞ってコサイン距離の小さい12件を選びます。1人あたり数百件を想定し、全件を正確に比較します。採点には構造化した点数を返せる既存の `askStructured` を使い、候補が変わったタスクにつき1回のリクエストにまとめます。0点を除いた上位5件を `fm_task_memory_links` に保存します。`fm_task_embeddings` の `user_id,task_id,model,embedding,updated_at,ranked_at` は本人として列を指定して読めます。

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

外部 AI への送信に同意しているときだけ、分解の入力に `context` を足します。同意が無い、または3秒以内に取れないときは `context` を省きます。記憶は通話と同じ `relatedTaskMemories` を使い、`kinds: ["way", "fact"]` で件数を絞る前に対象を限定します。分解時に題名を埋め込み直す処理はありません。記憶検索だけが失敗した場合、取得できたほかの項目は使えます。

| 項目 | 中身 | 上限 |
|---|---|---|
| `memories` | 承認された進め方（way）・事実（fact）。保存済みの関連順、次に類似順を使い、比較できないときは進め方を優先して新しい順 | 5 件、各 200 文字 |
| `past` | 同じ種類か題名の近い完了済みタスクの、本人が一つずつ完了にした行動（`did`）、本人が足した・直した節（`own`）、本人が外した行動（`removed`） | 2 件 |
| `category` | タスクの区分の名前 | 1 件 |
| `excerpt` | 取り込み元が渡した出どころの抜粋 | 400 文字 |
| `answers` | 同じ種類の別のタスクで、本人が選択式の質問に答えた内容 | 4 件 |

場所と時間帯の好みは配置に使うもので、分解には渡しません。健康・位置・作業時間の見積もりに触れる文は除きます。

`api` で `npm test -- decomposition-eval` を実行すると、架空のタスク 8 件について文脈なし・ありで OpenAI に送る本文を比べます。`DECOMPOSITION_EVAL_DIR=<出力先>` を付けると、Chat Completions にそのまま送れる JSON（`NN-<名前>.without.json` と `.with.json`）と差分の一覧（`context-diff.md`）を書き出します。外部には接続しません。

## 行動の大きさ

木の行動（`fm_task_nodes` の `is_action`）は、行動ごとの大きさを持ちます。ゴールと、大きさを付ける前に作った行動では全部 `null` です。`GET /v1/tasks` の節と、計画用の取得の両方に含めます。`fm_task_steps.minutes` は旧版の端末のために 25 のままです。

| 項目 | 中身 |
|---|---|
| `minutes` | かかる分数の中央値（5〜180） |
| `minutes_source` | 分数の出どころ。`stated`（本人の指定）/ `observed`（実績）/ `table`（工程表）/ `llm`（分解の見積もり）/ `default`（既定） |
| `demand_cognitive` / `demand_physical` / `demand_emotional` | 頭・体・気持ちの負荷。1 軽い / 2 ふつう / 3 重い |
| `splittable` | 途中で区切って再開できるか |
| `ai_assist` | AI が下準備できるか（`prep` / `none`） |
| `place` | その場所でしかできない行動だけ `home` / `work` / `away` |

- 分解では、モデルが行動ごとに見積もります。範囲外の値は端に寄せ、使えない分数は捨てます。大きさが欠けても分解は失敗しません。
- 種類の工程に対応する行動は、合計が工程表の分数から3割を超えて外れたら、比を保って工程表に合わせ、`table` にします。終えた行動も含めた全部の行動へ配り、残す行動の値は変えません。量が未入力なら、題名と完了の基準に書かれた量、種類の既定の量の順に使います。
- `actionWorks(task, ratios)` は、終えていない行動を木の順番で返します。欠けた分数は工程表、既定の25分の順に、欠けた負荷は工程表、タスクの `load` の順に補います。
- `loadEffortRatios(db)` は、種類ごとに「実績 ÷ 見積もり」の倍率（0.5〜2.0）を返します。1件ごとの比を範囲に収め、見積もりどおりの3件を足して平均します。1分未満、未完了、放置で閉じた記録、種類の無いタスクは使いません。倍率は `actionWorks` で1回だけ掛け、本人が指定した分数には掛けません。

`POST /v1/focus-sessions` の `plannedMinutes` は1〜180の整数です。省略時は25分です。分割できない行動にも開始と終了で同じ予定分数と開始時刻を送ります。当日の集中時間と上の倍率には、開始から終了までの秒数から `pausedSeconds` を引いた実働を使います。

## 今日の計画と通話

未適用のマイグレーションを順に適用し、API、各クライアントの順で反映します。計画用の読み取りは `progress_percent`、出欠の読み取りは `attendance`、分担候補の選出は `fm_group_request_options` を使います。DBが古いままのAPI更新では一覧の読み取りが失敗します。

- `future.through` は最長42日先です。今後の予定を読めた日までを使い、範囲外の締切は `horizonComplete: false` として扱います。翌日以降の配分は予測で、カレンダーに書き込みません。MCP に返す `get_schedule` の範囲は今日を含め最大14日です。
- `PATCH /v1/nodes/:id` で未完了の行動に `{ "progressPercent": 50 }` のように単独で送ります。値は 0、25、50、75 です。見積もり全体から毎回計算し直すので、同じ値を再送しても残りは減りません。時間経過で完了は付けません。
- 通話終了時に `supportsActionProgress=true` を指定すると、対象と進捗が一意な発言を `detail.actionProgress` で確認に出します。承認時に行動の題名と更新前の進捗を照合します。取消や言い直しで対象が曖昧になった場合は更新しません。
- 同じ進捗の直後に本人が「今日はここまで」と明言した場合、`actionProgress.pauseOn` に通話開始時の計画日を返します。午前4時が境目です。開始指定がこれからの作業と計画日内に締切を迎える作業は除きます。休止は端末で別に選び、進捗の承認だけでは予定を動かしません。
- 日付だけの締切は原則として前日の就寝までに準備します。「今日はここまで」でその目標まで使えないときは、実際の締切までの残り時間で配置し直します。期限のない作業で使った時間は同日分に含めます。タイマーなしの完了でも同日の候補を補充せず、実働時間は推定しません。
- `PATCH /v1/nodes/:id` の `{ "prepRequested": true }` は単独で送り、到着前の取消には `false` を送ります。新規依頼には本人の同意と `schedule`・`context` の有効な接続が必要です。取り消しは接続解除後も本人が行えます。
- 接続したAIが `list_tasks(requested_only: true)` で未着の依頼とその親を読み出します。先の依頼も対象で、時刻指定やAIの自動起動はありません。保存直前に `list_tasks(action_id: …)` で対象を確認し、依頼した一歩への `attach_preparation` に `action_id` と `expected_updated_at` を含めます。取り消しや変更を検知したら上書きしません。
- 締切の相談で下準備を依頼しても、届くまでは元の所要量を維持します。対象の一歩に成果物が付いた後だけ、軽・中・重について補正後の量の1/4・1/3・1/2を確認量の目安にします。最小は5分です。本人指定、観測済みの見積もり、先頭の開始指定と本人の進捗は優先します。

`POST /v1/plan/today` と `POST /v1/calls` は、[同じ計画](api/src/day-plan.ts)の `decision` を返します。時刻はエポックミリ秒です。`decision.next` が `start` または `wait` のとき、計画の `nextAction` はその一片です。ほかのときは `null` です。

- `rest` は `usual`、`short`、`very_short`、`unknown` のいずれかです。省略時は保存済みの `sleep_band` を使います。`easeToday` は `rest` がないときだけ効きます。
- `dayStart`、`tiredAt`、`lighterUntil` と `declined` の各項目の `until` は時差付きの日時です。`declined` は `actionId` と `until` の組の配列です。これらの入力と `rest` は保存しません。
- 同じ行動を分けたとき、`spread` の個数は初めて置いた日にだけ加え、分数は各日に置いた分を加えます。続きを置いた日は0個でも分数があります。
- MCP の `get_schedule` は、保存した一片の開始と終了、日ごとの個数と分数、締切の見通しを返します。タスクを変更してから計画を作り直すまでは見通しを `unknown` にします。`context` の許可がある場合、`preparations` に24時間以内に始まる未準備の `aiAssist: "prep"` の行動が入ります。本人が下準備を依頼した行動は `requested: true` です。許可と AI 同意が有効なら、開始時刻を過ぎても当日の未完了の枠に残っている間は取得できます。差分取得でも一覧全体を返します。`task_id` と `action_id` を `attach_preparation` に渡すと候補から外れます。

`POST /v1/recommendations/reactions` には `eventId`、`taskId`、`actionId`、`kind`（`started`、`not_now`、`lighter`）、`plannedMinutes`、`at` と任意の `reason`（`no_time`、`wrong_place`、`not_feeling`）を送ります。同じ本人の同じ `eventId` は再送しても1件として数え、204を返します。返事は90日で削除します。未完了の同じ行動に `not_feeling` が3件以上あると `decision.breakdownSuggestions` に `taskId` と `actionId` を返します。

### 計画を変える質問

[質問の候補](api/src/day-questions.ts)は、締切までの時間不足、確認待ちの時間帯、タスクの未回答の選択肢、夕方の空きから作ります。候補ごとの DB 読み出しはありません。通常の計画と同じ入力に選択肢を当てはめ、`compareAnswers` で変化が2点以上の最上位の1問だけを `decision.question` に入れます。3点以上なら `contact` が真です。質問がなければ項目ごと省きます。

| 項目 | 内容 |
|---|---|
| `id`、`topic` | 同じ用件を識別する ID と、`shortage`、`context`、`task`、`evening` のいずれか |
| `text`、`options` | 試算に基づく問いと、選択肢ごとの `id`、`label`、`outcome` |
| `taskId`、`contextId`、`expiresAt` | 該当する場合だけ、対象の ID と有効期限のエポックミリ秒 |

`POST /v1/questions/:id/answer` に、表示した選択肢の `optionId` と、計画を取得するときと同じ形の `day` を送ります。応答は組み直した `plan` と変化を伝える1文の `changed` です。端末の生活の時間帯に加える場合は `structured` も返します。端末は追加後に計画を読み直します。同じ回答の再送には現在の計画を返し、別の回答や無効になった問いには409を返します。夕方の予定はサーバーに保存せず、再送の照合には質問 ID と選択肢のハッシュを使います。

### 声で答える場合と自動着信

- 通話は同じ入力で質問を選び直します。`contact` が真のときは `question_text` と、ラベル・結果の組を JSON 文字列にした `question_options` を渡します。それ以外は聞き役に回り、最後に伝える一歩は `decision.next` だけから作ります。
- 質問の通話は `POST /v1/calls/:id/finish` で本人の言葉を照合します。タスクや文脈の答えは確認項目にし、`POST /v1/calls/:id/apply` で承認されたときに画面と同じ処理で反映します。端末で使う文脈には `contextId` と `structured` を返します。夕方の予定は、読み上げた範囲を照合できた場合だけ、単発の予定に対応した端末へ確認項目として返します。
- `GET /v1/me` と `PUT /v1/me` の応答は `profile.ring_for_calls`、更新の入力は `ringForCalls` です。新規・既存とも既定は入で、項目を送らない版の更新では設定を保ちます。朝夜の自動調整と時刻の設定は別に保存します。
- 朝・夜・予定後・未着手の自動着信には、許可と有効な用件が両方必要です。端末への送信前にも確かめます。本人からの発信と、本人が時刻を指定した試しの着信はこの条件の対象外です。

## タスクの分解で確かめる選択式の質問

分解のとき、答えによって木が大きく変わる点があれば、モデルが選択式の質問を最大 2 つ（各 2〜4 択）返します。木は最善の推測で先に完成させ、質問は `fm_task_questions` に保存します。ゴール・締切・かかる時間・体調を聞く質問、開いた質問、長すぎる質問は保存しません。質問を作るのは 1 つのタスクにつき 1 回だけです。

- タスクを返す API は、未回答の質問を `fm_task_questions`（`id`、`question`、`options`、`position`）に含めます。
- `POST /v1/tasks/:id/questions/:questionId/answer` に `{ "option": 番号 }`、`{ "text": "短い自由文" }`、`{ "dismiss": true }` のどれかを送ります。答えると、確定済みの節を保ったまま答えを入力（`answers`）に渡して分け直します。体調や所要時間に触れる自由文は `422 invalid_answer` で保存しません。
- 既に締切の質問が残っている場合は、本人の答えから日時が一つに決まったときだけ `due_at` を更新します。分解時にモデルが新たな締切を補うことはありません。

このタスク自身の質問の生成と回答（`answers`）には、追加の AI 同意判定を設けていません。別のタスクの回答を使う場合は、上記の `context.answers` の同意条件が適用されます。

`api` で `npm test -- questions` を実行すると、外部に接続せずに検証できます。

## FELSMATA のタスク候補

接続した AI エージェントが本人の許可した範囲で用件を探し、MCP の `propose_tasks` に `candidates` を1〜10件渡します。各候補の `title` は120字以内、`origin` は出どころの `kind`（`mail` / `chat` / `calendar` / `document` / `other`）と `label`（80字以内）が必須です。`origin.excerpt`（300字以内）、`origin.url`（HTTPS）、`due_at`（オフセット付き）、`reference`（200字以内）は省略できます。同じ用件には同じ参照を使います。

`results` は入力順で、`status` が `created` または `duplicate` ならタスクの `id` が付きます。`limit` と `invalid` には ID が付きません。定期実行で提案できます。`add_task` は本人が会話で直接頼んだときだけ使い、両方合わせて本人ごとに直近24時間で20件まで作れます。

本人の `GET /v1/tasks` と `GET /v1/tasks/:id` では、`source: "mcp"` の候補に任意の `origin` が付きます。参照は返しません。本人が `PATCH /v1/tasks/:id` で `{"status":"open"}` を送るまで Inbox に留まります。

本人と接続元ごとの参照を先に調べ、次に本人の未完了・Inbox の題名と照合します。AI 同意と Sarashina の鍵があるときは、送信可能な題名だけを比較に使い、出どころや参照は埋め込みに含めません。

- 同一人物・同一モデルの `fm_query_embeddings` を先に使い、未登録なら `fm_task_embeddings` も参照します。タスク側はゴールが空で、埋め込んだ題名が MCP の正規化後の文字列と一致する場合に限ります。ゴールを含むベクトルを題名同士の比較に混ぜません。
- 新たに埋め込むのは候補最大10件と既存の題名のうち文字の近い最大16件です。MCP の接続許可と本人の同意を予約時にも確認します。送信枠がないときも、使用できる保存済みのベクトルは照合に使います。
- 題名の数字が異なる組は区別します。ベクトルがそろえば類似度0.90以上、そろわなければ文字の重なり（Dice 係数）0.80以上を重複とします。保存後の索引更新の対象は新規作成分です。

外部接続を差し替えた検査は `api` で `npm test -- mcp-proposals memory-search`、DB の権限・競合の検査は上の `sh supabase/tests/run.sh` で実行できます。

## AI から受け取る暮らしと仕事の前提

接続した AI・貼り付け・共有シートから届いた前提は `fm_context_items` に確認待ちで入ります。本人が受理するまで、計画も通話もこの表を読みません。

- 種類は `routine`（毎週の予定）、`commitment`（一度きりの予定）、`preference`（向く時間帯・場所）、`work_style`（進め方）、`project`（進行中の仕事と前提。他の人の担当もここ）です。`basis` で本人の発言と推測を分けます。
- `routine` と `commitment` は、時刻が分からなければ `structured` が null のまま届きます。受理には時刻が要るので、アプリが聞いて `structured` に添えます。添えないと 422 `structured_required` を返します。
- 受理すると `preference` / `work_style` / `project` は `fm_memories` へ1度だけ写ります。`routine` / `commitment` は受理の印だけを付け、端末が生活の時間帯に入れます。取り消すと写した記憶も消え、本人が記憶を消すと前提も取り消しになります。
- 健康状態・気分の話と命令文は保存しません。就寝・起床の時刻と作業の所要時間は通します。却下した前提は、同じ参照でも同じ文でも戻りません。

| 入口 | 内容 |
|---|---|
| `GET /v1/context` | `{ pending, accepted }`。終わった一度きりの予定は返しません |
| `POST /v1/context/:id/reply` | `{ accept, structured? }`。返事のあとの項目を返します。送り直しは1回分です |
| `POST /v1/ingestions` | `{ text, source: "paste" \| "share", now }` を1回の構造化出力でタスク・予定・前提に分け、`{ tasks, context }` を返します。タスクは Inbox に入ります。同じ計画日に同じ文章を送り直しても増えません。`ai-v2` の同意が無ければ 403 `ai_consent_required` です |
| MCP `get_context_request` | 計画に効くのに分からないことを最大5件、質問と見本で返します |
| MCP `share_context` | 1〜20件を確認待ちに入れます。直近24時間で20件までです |
| MCP `list_tasks` の `action_id` | `context` も許可した接続で、未完了かつ資料のない一歩について、親の目標とタスク自体の題名・ゴール・期日・更新日時だけを取得します。無関係な枝や他のタスクを含めません |
| MCP `attach_preparation` | 未完了のタスクか行動に、要約（300字以内）と HTTPS のリンク（5件以内）を付けます。`/v1/tasks` のタスクと節に `preparation` として返ります |

`share_context` と `attach_preparation` には、OAuth の範囲 `context` が要ります。クライアントが求め、本人が同意画面で許可した接続にだけ付きます。以前の接続は読み取りと候補の追加だけを続けられ、書き込むと 403 とつなぎ直しに要る範囲を返します。

一歩を指定した依頼では、取得した `updated_at` を `attach_preparation` の `expected_updated_at` に渡します。タスクが更新されたか、先に資料が届いた場合は `stale` を返して保存しません。従来の版指定なしの呼び出しは同じ対象の資料を置き換えます。接続一覧の `can_prepare` が真の接続だけを下準備に使えます。

検査は `api` で `npm test -- context ingestion task-preparations mcp-oauth mcp-connections`、DB は `sh supabase/tests/run.sh` です。

## Notion の取り込み

本人が接続した Notion の共有範囲で、`GET /v1/notion/sources` はデータベースと単独ページを、`GET /v1/notion/candidates` は取り込み元と未完了の候補をまとめて返します。まとめて調べる対象は最大5データベース・10ページです。個別には `GET /v1/notion/databases/:id/rows` と `GET /v1/notion/pages/:id/rows` を使います。従来の `GET /v1/notion/databases` も使えます。

候補の取り込み元は `sourceType`、`sourceId`、`sourceTitle` で示します。データベース行の `externalId` は `notion:<ページID>`、ページ内の未チェックの To-do は `notion:block:<ブロックID>` です。取り込み済みの ID は除きます。一括取得とページ取得では、探索の上限に達して続きがある場合に `truncated` が真になります。Notion の待ち時間の指定が2秒以下なら最大2回再試行し、続行できないときは `429 notion_rate_limited`、再接続が必要なときは `409 notion_reauthorization_required` を返します。

## 場所の扱い

場所は種類（`home` / `work` / `away` / `other`）と任意の名前（20文字以内）を受け取ります。座標は受け付けません。通話で予定と配置に名前を添えるのは AI 同意があるときだけです。計画の入力（`POST /v1/plan/today`、`POST /v1/calls`）は、予定ごとの `place` と、空き時間にいる場所の `places` を任意で受け取ります。場所の記憶（向く・向かない × 負荷）は時間帯の記憶と同じ帯として配置に効かせ、置いた集中に `where` を付けます。場所が届かないときの案は変わりません。

集中の記録（`POST /v1/focus-sessions`）は始めたときの `place` を任意で受け取り、最初に届いた場所の種類だけを残します。配置と提案にも名前を保存しません。直近90日の返事と集中の記録から、負荷ごとの時間帯の傾向を2時間刻みで求めます。場所の傾向は種類ごとに求めます。案だけでは学習しません。本人が指定した好みを優先します。

到着・出発・予定終了時は `POST /v1/place-suggestions` に `now`、`trigger`（`arrived` / `left` / `event_ended`）、`place`、任意の `nextEventAt` を送ります。合意した開始時刻、締切の近さ、場所の記憶、場所の実績の順に行動を1つ選び、通知の文面を返します。通知を出すのは端末です。本人の応答は `PATCH /v1/place-suggestions/:id` の `response`（`accepted` / `declined`）で1回だけ記録します。

提案は1計画日3回までです。起床前・就寝の1時間前以降、未終了の集中の予定の分数に5分を足した時刻まで、断った提案の作成から2時間未満、同じ場所・同じきっかけで30分未満、次の予定の5分前までに行動の一片が終わらないときや、候補がないときは `skip` で理由を返します。

## ブッチングの出欠と分担

会議の出欠は `PUT /v1/groups/:groupId/meetings/:meetingId/attendance` に `attendance` と現在表示している `previous` を送って更新します。どちらも `attending`、`declined`、`async`、未回答の `null` のいずれかです。登録された本人だけが会議終了まで変更でき、別の画面で回答済みなら再取得します。出欠の保存は外部送信を行いません。

未割当の分担依頼は `fm_group_request_task`、承諾・見送り・撤回は `fm_group_resolve_task_request` を使います。同じタスクを見送った人を後の提案から外します。候補者がいない場合は未割当のままです。DBの権限と競合は `group_meeting_attendance.sql` と `group_task_requests.sql` を含む標準検査で確認します。

## ブッチングの無理ぽ

判定には `TYPESAFE_API_KEY` を使います。本人の判定への同意と今日の段階が必要です。判定できない場合や判定が許さない場合も、本人が書いてコピーできます。

文面の生成は `MURIPO_SARASHINA_ENABLED` が `"true"` のときに Sarashina を使います。本番の設定は `"true"` です。生成への同意と `SARASHINA_API_KEY` がそろうまでは Sarashina を呼ばず、判定が許すときだけ固定のひな形を返します。`"false"` にすると常にひな形です。通話用の埋め込みにはこの設定を使いません。

判定と生成の分岐は `api` で `npm test -- muripo` を実行すると、外部に接続せずに検証できます。

## ブッチングのチームへの自動通知

共有設定で本人がチームごとに投稿先と固定文を確認し、通知の判定に段階を使うことに同意すると有効になります。無理ぽの同意は使いません。接続先や共有範囲が変わると、再確認するまで止まります。

既存の定期処理が `TIME_ZONE` の8時から21時の直前まで、15分ごとに対象を確認します。Worker に `SUPABASE_SERVICE_ROLE_KEY`、`TYPESAFE_API_KEY`、使うコネクタの設定が必要です。当日の総合が低く、直前7日間に3日以上の記録があり、Jev が許可した場合だけ投稿します。判定と投稿は同日にやり直しません。

`api` で `npm test -- notices` を実行すると外部に投稿せずに検証できます。同意の失効や同時実行を含む DB の検証には上の `sh supabase/tests/run.sh` を使います。
