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

## FELSTUNING の通話の更新順

対象環境と更新内容の承認を得てから、リポジトリ直下の[配信用 CLI](../ops/cli.mjs) で **DB → ElevenLabs → API → iOS** の順に更新します。API を先に更新すると、冒頭で案を伝えた直後に古い台本が同じことを聞き返すおそれがあります。

1. **DB**　`node ops/cli.mjs run db:migrate-plan` で未適用の移行を調べ、`run db:migrate-apply` で番号順に適用します。下表は関連する移行の抜粋です。
2. **ElevenLabs**　通常通話のエージェントと共有中の道具、Webhook の宛先を確認し、`run agent:sync-elevenlabs --with-prompt` で[台本](agent/system-prompt.md)と[道具・動的変数](agent/create_agent.py)を同期します。新しい台本は `call_brief` が空の間は従来の変数を参照します。道具のヘッダーとモデルの順を読み直します。
3. **API**　`run worker:deploy-api` で Worker を更新します。`CALL_BRAIN` のバインディング、冒頭の案、通話中の道具、終了後の承認を確認します。旧版端末の朝・夜・本人発信では、候補の採否を尋ねずに通話を始められることを確かめます。
4. **iOS**　同意画面と候補の採否に対応する版を配信します。すべての通話で開始時に `supportsTaskDecisions` を送ること、端末での着信・通知、承認後のタスクを確認します。

DB には PostgreSQL 18 と同じバージョン向けの pgvector を用意し、`extensions` スキーマで `vector` を使えるようにします。既存の埋め込みを `vector(1536)` に変換する移行は、型変更中に書き込みを待たせるため、低負荷時に実施します。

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
| `20261225025544` → `20261225031410` | 接続ごとの初回確認と、新規プロフィールの自動着信をオフにする設定 |
| `20261226152218` → `20261226153035` → `20261226155026` | 鍵付きの接続、質問表の対話、下準備の再開先 |
| [`20261227134800`](supabase/migrations/20261227134800_fm_call_offers.sql) → [`20261227134810`](supabase/migrations/20261227134810_fm_introduction_inbox.sql) | 提示した案の記録、初回の8問、候補とプロジェクト |
| [`20261227150000`](supabase/migrations/20261227150000_fm_review_task_decisions.sql) → [`20261228000100`](supabase/migrations/20261228000100_fm_call_context.sql) | 通話後の候補の採否、承認内容からの要約、締切なしの印、AI 同意の両版への対応 |
| [`20261228083703`](supabase/migrations/20261228083703_fm_introduction_candidates_review.sql) | 初回の対話で作る候補の別枠、食い違った締切の印 |

未適用の一覧に `20261226155702` がある場合は、初回確認の旧形式（v1・v2）を使う端末が残っていないことを先に確認します。この移行は旧形式の未反映の回答、専用の表と関数を削除します。質問表を使う対話、反映済みのタスクと記憶は残ります。

本番利用前に、承認済みの記憶、タスクの題名とゴール、MCP の候補と既存タスクの題名を Sarashina に送ること、OpenAI による関連度の採点と分解への文脈の追加、貼り付け・共有した文章の整理が同意の説明に含まれることを確認します。これらの処理には `ai-v2` または `ai-v3` の同意と日時が必要です。Worker には埋め込み用の `SUPABASE_SERVICE_ROLE_KEY` と `SARASHINA_API_KEY`、採点用の `OPENAI_API_KEY` と `OPENAI_MODEL` を設定します。

## FELSMATA の記憶検索

本人の `Db` で [relatedTaskMemories](api/src/memory/memory-search.ts) に未完了のタスク ID を優先順で渡します。`await relatedTaskMemories(db, [task.id], { limit: 5 })` は、AI 同意を確認した上で承認済みの長期記憶を返します。最大8タスクから各1位、各2位の順に重複を除き、全体で最大16件です。保存済みの結び付けがなければ同じ RPC で類似順に選び、比較できなければ新着順を使います。500ms の期限切れや取得失敗では空配列を返します。

通話時の[記憶検索](api/src/memory/memory-search.ts)にはタスクを使います。`ai-v3` の同意で通話用に受け取った基礎情報や予定名も、検索や埋め込みには渡しません。検索に失敗したときは取得済みの直近の記憶を使います。分解では対象の記憶を進め方と事実に絞ります。

1. DB は本文を複製せず、本人が承認した長期記憶（進め方・事実）と未完了のタスクを計算対象に登録します。受信箱の候補は採用後に登録します。保存後の `waitUntil` と15分ごとの cron が、記憶は本文、タスクは題名とゴールを1件ずつ埋め込みます。送信対象外の文は除外し、通信失敗や中断は2分後から再取得できます。本人の同意取り消しや原文変更後は処理中だった結果を採用しません。
2. 記憶・タスク・MCP の提案で、全利用者を通じて直近60秒に合計60件までの送信枠を共有します。提案の照合ではキャッシュにない分だけ最大8件ずつ DB で予約します。予約できた件数だけを送信し、枠がなければ新たな埋め込みを呼びません。移行時の不足分も同じ枠で順次埋まります。
3. 本人・モデルで絞ってコサイン距離の小さい12件を選びます。1人あたり数百件を想定し、全件を正確に比較します。採点には構造化した点数を返せる既存の `askStructured` を使い、候補が変わったタスクにつき1回のリクエストにまとめます。0点を除いた上位5件を `fm_task_memory_links` に保存します。`fm_task_embeddings` の `user_id,task_id,model,embedding,updated_at,ranked_at` は本人として列を指定して読めます。

本人の認証付きで `GET /v1/memories/search-status` を呼びます。入力は不要です。`memoryCount` と `embeddedMemoryCount` は長期記憶の総数と埋め込み済み件数、`taskCount` と `embeddedTaskCount` は未完了のタスクの同じ件数です。`lastEmbeddedAt` は最後の埋め込み、`lastCalculatedAt` は最後の採点の日時です。`tasks` は `taskId`、`linkCount`、`lastCalculatedAt` の配列です。未計算の日時は `null` です。送信対象外の文も総数に含めるので、埋め込み済み件数と差が残ることがあります。採点済みで全件0点の場合は結び付けが0件でも採点日時が残ります。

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

次に OpenAI に10件を送り、`$work/ratings.jsonl` に保存します。次のコマンドで各タスクの上位5件の番号、Recall@5、nDCG@5 と全体平均を確認します。正解は[各組](api/test/memory/memory-evaluation.ts)の先頭2件で、利得は順に3と1です。3件目は題材だけが似た例です。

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
- `loadEffortRatios(db)` は、種類ごとに直近6件までの「実績 ÷ 見積もり」を0.5〜2.0に収め、見積もりどおりの3件を足して平均します。1分未満、未完了、放置で閉じた記録、種類の無いタスクは使いません。`actionWorks` は既定値以外の見積もりについて、大きい方が小さい方の1.5倍以内に収まる実績が3件以上あれば、その組で倍率を求めます。補正は1回だけで、本人指定と実績由来の分数は維持します。

`POST /v1/focus-sessions` の `plannedMinutes` は1〜180の整数です。省略時は25分です。分割できない行動にも開始と終了で同じ予定分数と開始時刻を送ります。当日の集中時間と上の倍率には、開始から終了までの秒数から `pausedSeconds` を引いた実働を使います。

## 今日の計画と通話

計画用の読み取りは `progress_percent`、出欠の読み取りは `attendance`、分担候補の選出は `fm_group_request_options` を使います。DB が古いままの API 更新では一覧の読み取りが失敗します。

- `future.through` は最長42日先です。今後の予定を読めた日までを使い、範囲外の締切は `horizonComplete: false` として扱います。翌日以降の配分は予測で、カレンダーに書き込みません。MCP に返す `get_schedule` の範囲は今日を含め最大14日です。
- `future.calendarChecked` が明示的に真のときだけ、通話で[今日すべて休む場合の試算](api/src/calls/call-rest-forecast.ts)を使えます。対象は明日の時刻が分かる締切のうち、近い順に最大3件です。今日の空きをゼロにして再計算し、明日に仮置きできた分数と、通常の見通しと同じ余裕を含む不足分数を分けます。試算で実際の予定を変更しません。
- `omitCondition` はそのリクエストで保存済みの日次判定を参照しない指定です。日次記録の削除は行いません。`easeForNow` と日次の回復の段階は同じ判定にまとめ、両方が該当しても二重に負荷を下げません。
- `PATCH /v1/nodes/:id` で未完了の行動に `{ "progressPercent": 50 }` のように単独で送ります。値は 0、25、50、75 です。見積もり全体から毎回計算し直すので、同じ値を再送しても残りは減りません。時間経過で完了は付けません。
- 通話終了時に `supportsActionProgress=true` を指定すると、対象と進捗が一意な発言を `detail.actionProgress` で確認に出します。承認時に行動の題名と更新前の進捗を照合します。取消や言い直しで対象が曖昧になった場合は更新しません。
- 同じ進捗の直後に本人が「今日はここまで」と明言した場合、`actionProgress.pauseOn` に通話開始時の計画日を返します。午前4時が境目です。開始指定がこれからの作業と計画日内に締切を迎える作業は除きます。休止は端末で別に選び、進捗の承認だけでは予定を動かしません。
- 日付だけの締切は原則として前日の就寝までに準備します。「今日はここまで」でその目標まで使えないときは、実際の締切までの残り時間で配置し直します。期限のない作業で使った時間は同日分に含めます。タイマーなしの完了でも同日の候補を補充せず、実働時間は推定しません。
- `PATCH /v1/nodes/:id` の `{ "prepRequested": true }` は単独で送り、到着前の取消には `false` を送ります。新規依頼には本人の同意と `schedule`・`context` の有効な接続が必要です。取り消しは接続解除後も本人が行えます。
- 接続したAIが `list_tasks(requested_only: true)` で未着の依頼とその親を読み出します。先の依頼も対象で、時刻指定やAIの自動起動はありません。保存直前に `list_tasks(action_id: …)` で対象を確認し、依頼した一歩への `attach_preparation` に `action_id` と `expected_updated_at` を含めます。取り消しや変更を検知したら上書きしません。
- 締切の相談で下準備を依頼しても、届くまでは元の所要量を維持します。対象の一歩に成果物が付いた後だけ、軽・中・重について補正後の量の1/4・1/3・1/2を確認量の目安にします。最小は5分です。本人指定、観測済みの見積もり、先頭の開始指定と本人の進捗は優先します。

`POST /v1/plan/today` と `POST /v1/calls` は、[同じ計画](api/src/planning/day-plan.ts)の `decision` を返します。時刻はエポックミリ秒です。`decision.next` が `start` または `wait` のとき、計画の `nextAction` はその一片です。ほかのときは `null` です。

- `rest` は `usual`、`short`、`very_short`、`unknown` のいずれかです。省略時は保存済みの `sleep_band` を使います。`easeToday` は `rest` がないときだけ効きます。
- `dayStart`、`tiredAt`、`lighterUntil` と `declined` の各項目の `until` は時差付きの日時です。`declined` は `actionId` と `until` の組の配列です。これらの入力と `rest` は保存しません。
- 同じ行動を分けたとき、`spread` の個数は初めて置いた日にだけ加え、分数は各日に置いた分を加えます。続きを置いた日は0個でも分数があります。
- MCP の `get_schedule` は、保存した一片の開始と終了、日ごとの個数と分数、締切の見通しを返します。タスクを変更してから計画を作り直すまでは見通しを `unknown` にします。`context` の許可がある場合、`preparations` に24時間以内に始まる未準備の `aiAssist: "prep"` の行動が入ります。本人が下準備を依頼した行動は `requested: true` です。許可と AI 同意が有効なら、開始時刻を過ぎても当日の未完了の枠に残っている間は取得できます。差分取得でも一覧全体を返します。`task_id` と `action_id` を `attach_preparation` に渡すと候補から外れます。

`POST /v1/recommendations/reactions` には `eventId`、`taskId`、`actionId`、`kind`（`started`、`not_now`、`lighter`）、`plannedMinutes`、`at` と任意の `reason`（`no_time`、`wrong_place`、`not_feeling`）を送ります。同じ本人の同じ `eventId` は再送しても1件として数え、204を返します。返事は90日で削除します。未完了の同じ行動に `not_feeling` が3件以上あると `decision.breakdownSuggestions` に `taskId` と `actionId` を返します。

### 計画を変える質問

[質問の候補](api/src/planning/day-questions.ts)は、締切までの時間不足、確認待ちの時間帯、タスクの未回答の選択肢、夕方の空きから作ります。候補ごとの DB 読み出しはありません。通常の計画と同じ入力に選択肢を当てはめ、`compareAnswers` で変化が2点以上の最上位の1問だけを `decision.question` に入れます。3点以上なら `contact` が真です。質問がなければ項目ごと省きます。

| 項目 | 内容 |
|---|---|
| `id`、`topic` | 同じ用件を識別する ID と、`shortage`、`context`、`task`、`evening` のいずれか |
| `text`、`options` | 試算に基づく問いと、選択肢ごとの `id`、`label`、`outcome` |
| `taskId`、`contextId`、`expiresAt` | 該当する場合だけ、対象の ID と有効期限のエポックミリ秒 |

`POST /v1/questions/:id/answer` に、表示した選択肢の `optionId` と、計画を取得するときと同じ形の `day` を送ります。応答は組み直した `plan` と変化を伝える1文の `changed` です。端末の生活の時間帯に加える場合は `structured` も返します。端末は追加後に計画を読み直します。同じ回答の再送には現在の計画を返し、別の回答や無効になった問いには409を返します。夕方の予定はサーバーに保存せず、再送の照合には質問 ID と選択肢のハッシュを使います。

### 通話の開始と同意

[`POST /v1/calls`](api/src/routes/calls.ts) は、開始時点の計画から[用件書](api/src/calls/brief/call-brief.ts)を作ります。`variables.call_brief` は JSON 文字列です。`opening` を最初に伝え、`steps` の順に `unknowns` のうち答えで計画が変わる点だけを聞きます。`offers` は提示する案、`background` は分かっていること、`doneWhen` は通話を終える条件です。

確認画面で候補の採否と手順を扱える端末は、通話の種類を問わず、開始時の本文に `"supportsTaskDecisions": true` を加えます。省略または `false` の場合、候補の採否も、あいまいな作業の終わりの形も尋ねません。候補を確かめる `"kind": "intake"` では `true` が必須です。満たさない場合は HTTP 400 を返します。

本人が追加の共有に同意したら、`PUT /v1/me` で `{"aiConsent":{"enabled":true,"version":"ai-v3"}}` を保存します。`ai-v2` を送る端末の同意はその版で保存します。`{"aiConsent":{"enabled":false}}` で取り消せます。[保存済みの版と日時](api/src/ai/ai-consent.ts)が有効な `ai-v3` のときだけ、通常の通話で次の追加資料を使います。それ以外は両方とも破棄します。

| 開始時に毎回送る任意の配列 | 上限と用途 |
|---|---|
| `personalFacts` | 24件。`topic` は `role`、`project`、`person`、`blocker`、`tool` のいずれか。`text` は200字以内。端末にある基礎情報を背景に添えます |
| `eventTitles` | 40件。時差付きの `start` で予定と照合し、40字以内の `title` を案の読み上げに使います。題名がなければ「13時からの予定」のように時刻で伝えます |

追加資料は DB やログに記録しません。読み上げと[保存する案](api/src/calls/brief/offers.ts)を分け、`fm_calls.offers` の `spoken` は予定名を省いて開始日時と分数から組み立てます。予定名を使った通話では、自由文の要約を保存せず、承認したタスクの種類や時刻から要約を作ります。開始の合意は、題名を添えた発話への「うん」も照合できます。

### 通話中の道具

ElevenLabs は [`POST /v1/call-tools/<名前>`](api/src/routes/call-tools.ts) を呼びます。`Authorization` に `variables.secret__call_token`（`Bearer ` 込み）、`X-Call-Id` に `variables.secret__call_id` をそのまま設定します。印と資料は通話ごとに分け、道具用の資料は暗号化します。別の通話、終了後、期限切れ、必要な同意の撤回後は拒否します。印を発行できない場合も通話は始められます。

道具の期限は開始から通常15分、サーバーからの短い声かけは3分です。`nudge` では、着信は `actionId` だけ、通知からの「電話で相談」は `actionId` と `taskId` の両方を送ります。本人が始めた相談は15分です。`actionId` がなく発信元を区別できない場合も、相談を途中で切らないよう15分とします。

| [道具](api/src/calls/brief/tools.ts) | 入力と結果 |
|---|---|
| `task_detail` | 用件書の参照名 `task`（例 `t1`）で作業・候補の詳細、手順、下準備、締切を読みます。確認済みの締切なしは `noDeadlineConfirmed: true`。初回の進み具合は `progressNote`、行動の進捗率は `actions[].progress` です |
| `find_times` | `task`、`day`（`today` または `tomorrow`）、`period`、`after`、`busy`、`smallStep` から検査済みの開始案を最大3件返します。読み上げるのは一度に1件です |
| `check_change` | `task`、`change`、`busy` を使って見通しを試算します。`postpone` では `until` が必要で、`stop_today` では省きます |

`busy` は時差付きの `start` と `end` の組を12件まで送れます。通話中に計画は変更しません。端末の `note_item` は引き続き本人が伝えた内容を確認用に控えます。

### 通話後の確認

候補の採否と手順を扱える端末は、[次の3経路](api/src/routes/call-review.ts)すべてにクエリ引数 `supportsTaskDecisions=true` を付けます。

1. `POST /v1/calls/:id/finish` は本人の返事と提示した案を照合します。候補の採用は `detail.intake: "adopt"`、見送りは `"drop"`、手順は `detail.outline`、プロジェクトは `detail.project` です。`detail.needsConfirmation: true` の項目は最初は選択しません。
2. `GET /v1/calls/pending` は未確認の項目を返します。端末が扱えない項目を含む通話は一覧から外します。
3. `POST /v1/calls/:id/apply` に `{"acceptedIds":["00000000-0000-4000-8000-000000000001"]}` で承認した ID だけを送ります。候補を引き受けると `open` になり、見送りは本人の未確定の候補だけを削除します。反映後はタスクを読み直します。

本人が「締切は無い」と明言した場合は確認項目に `detail.noDeadline: true` を返します。`supportsTaskDecisions` を送らない端末には、代わりに表示名へ「（締切なし）」を添えます。承認すると締切を空にして `fm_tasks.no_deadline_confirmed` を立て、次の通話では聞きません。後で締切を設定すると印は外れます。確認中に元の締切が変わった場合は上書きしません。

### 従来の質問と自動着信

- 従来の端末で候補確認や追加資料のない通話では、計画と同じ入力で質問を選び直します。`contact` が真で、まだ答えのない質問には `question_text` と `question_options` を渡します。
- 質問の通話は `POST /v1/calls/:id/finish` で本人の言葉を照合します。タスクや文脈の答えは確認項目にし、`POST /v1/calls/:id/apply` で承認されたときに画面と同じ処理で反映します。端末で使う文脈には `contextId` と `structured` を返します。夕方の予定は、読み上げた範囲を照合できた場合だけ、単発の予定に対応した端末へ確認項目として返します。
- `GET /v1/me` と `PUT /v1/me` の応答は `profile.ring_for_calls`、更新の入力は `ringForCalls` です。初回設定中は自動着信を止めます。新規はオフで、初回完了時に明示的にオンを選んだ場合だけ有効にします。完了済みのプロフィールは項目を省略すると既存の設定を保ちます。朝夜の自動調整と時刻の設定は別に保存します。
- 朝・夜・予定後・未着手の自動着信には、許可と有効な用件が両方必要です。端末への送信前にも確かめます。本人からの発信と、本人が時刻を指定した試しの着信はこの条件の対象外です。
- 未完了の作業か候補があれば、時刻を設定した朝夜の連絡を予約します。`PATCH /v1/nodes/:id` の `done` で最後の作業を完了すると、作業に基づく予約は外れます。取り消すと次の同期を待たずに戻ります。
- 電話が切でも朝夜と合意した開始の通知は届きます。「今日はここまで」や休憩では、対象の行動ごとに `POST /v1/calls/not-started` へ `actionId` と任意の `reason` を送ります。見送りを記録した行動の開始は、同じ計画日には電話も通知も出しません。休憩のように終わりが決まっている場合は、オフセット付きの ISO 8601 で `until` を添えます（例 `{"actionId":"00000000-0000-4000-8000-000000000001","until":"2026-12-28T08:45:00+09:00"}`）。その時刻までは声をかけず、過ぎても始まっていなければ改めて確かめます。見送りを取り消すときは `DELETE /v1/calls/not-started/:actionId` を送ります。取り消せたら 204、記録がなければ 404 です。
- 本人が行動を指定して相談を始めた場合（`POST /v1/calls` の `kind: "nudge"` に `actionId`）は、その行動の同じ開始について電話も通知も重ねません。開始時刻が変われば改めて確かめます。

## タスクの分解で確かめる選択式の質問

分解のとき、答えによって木が大きく変わる点があれば、モデルが選択式の質問を最大 2 つ（各 2〜4 択）返します。木は最善の推測で先に完成させ、質問は `fm_task_questions` に保存します。ゴール・締切・かかる時間・体調を聞く質問、開いた質問、長すぎる質問は保存しません。質問を作るのは 1 つのタスクにつき 1 回だけです。

- タスクを返す API は、未回答の質問を `fm_task_questions`（`id`、`question`、`options`、`position`）に含めます。
- `POST /v1/tasks/:id/questions/:questionId/answer` に `{ "option": 番号 }`、`{ "text": "短い自由文" }`、`{ "dismiss": true }` のどれかを送ります。答えると、確定済みの節を保ったまま答えを入力（`answers`）に渡して分け直します。体調や所要時間に触れる自由文は `422 invalid_answer` で保存しません。
- 既に締切の質問が残っている場合は、本人の答えから日時が一つに決まったときだけ `due_at` を更新します。分解時にモデルが新たな締切を補うことはありません。

このタスク自身の質問の生成と回答（`answers`）には、追加の AI 同意判定を設けていません。別のタスクの回答を使う場合は、上記の `context.answers` の同意条件が適用されます。

`api` で `npm test -- questions` を実行すると、外部に接続せずに検証できます。

## FELSTUNING と接続先 AI の対話

### 接続

本人の認証が必要な `POST /v1/mcp/links` に `client`（`claude`、`muse`、`dot`、`grok_bot`、`claude_code`、`codex`、`grok_build`、`other`）を渡すと、201 で `connectionId`、`url`、`expiresAt` が返ります。発行は本人ごとに直近15分で5回までです。URL 自体が認証情報です。ログやエラーに残さず、Worker の `redact_query_string = true` を保ちます。DB には鍵のハッシュだけを保存します。

- 発行から15分以内に最初の `POST /mcp?k=…` が認証されると、接続が有効になり `GET /v1/mcp/connections` に載ります。以後は本人が `DELETE /v1/mcp/connections/:id` で取り消すまで使えます。未使用のまま期限が切れた鍵や、取り消した鍵への応答は 404 です。
- OAuth では引き続き確認コードと Bearer を使えます。両方の鍵が届いた場合は Bearer が優先です。OAuth で範囲を省略すると `schedule context` を提示し、明示した `schedule` はそのままです。鍵付き URL の範囲は `schedule context` です。

### 初回の対話

1. iPhone は文脈を扱える各接続で [`POST /v1/mcp/introductions`](api/src/routes/agent-introductions.ts) に `connectionId` と `questions` を送ります。[質問表](supabase/migrations/20261227134810_fm_introduction_inbox.sql) の順に、役割、プロジェクト、関わる人、用件、定期的な予定、生活リズム、進みを妨げるもの、道具の8問です。接続ごとに全問を尋ねます。
2. MCP の `start_planning` で接続先の AI が `get_introduction` を呼びます。[`answer_introduction`](api/src/mcp/agent-introduction.ts) に `id`、`question`（問いのキー）、`answer`（2,000字以内の自由文）を送ります。分からない場合は空文字です。項目に分けた `items` でも答えられます。`answer` と `items` は片方だけを送ります。
3. [回答の読み取り](api/src/mcp/introduction-items.ts)では、連絡先などを伏せ、健康に関する内容や命令を項目ごとに除きます。保存済みの AI 同意が有効で、利用できるときに構造化出力を使い、それ以外は文ごとに読みます。`basis` は本人の明言なら `user_said`、推測なら `inferred` です。`due_on` は本人が明言した用件の年月日だけを扱います。`dropped` に除外・重複件数を返します。
4. 8問の後、締切の分からない用件、用件の抜けたプロジェクト、プロジェクトに属さない用件を合計3問まで深掘りします。`next.follow_up` があれば、その番号を `follow_up` に付けて `tasks` に答えます。`next` が `null` になれば終了です。直前と同じ回答の再送には同じ結果を返します。
5. 全回答がそろうと用件を受信箱の候補（`fm_tasks.status = "inbox"`）にし、`created_task` に候補 ID を返します。別の接続から同じ用件が届いた場合は重複を避け、食い違う締切を空欄にします。候補に入らなかった項目では `created_task` が `null` のままです。初回の対話で作れる候補は、全接続を合わせて本人ごとに直近24時間で60件までです。`propose_tasks` と `add_task` の20件とは別に数えます。上限を超えた件数は受領結果の `limited` に返し、既存の候補との照合は続けます。
6. iPhone は `GET /v1/mcp/introductions/:id` で状態と `turns` を読みます。各問の `items` は最大12件で、深掘りは `tasks` の同じ項目を補います。`follow_ups` は質問と状態、`project` はプロジェクト名です。旧版のように `people` を含まない5問以内なら、1問3件までで `project` と `follow_ups` を省きます。
7. 同じ経路の `PATCH` に `item`、`accept`、任意の `text` を送ります。文は元のままか、一部を伏せたものに限ります。`accept: true` の用件は候補に留め、通話後に本人が採用を承認してからタスクにして分解します。`accept: false` はこの対話機能で作った本人の未確定の候補だけを削除します。定期的な予定や好みは、本人の承認後に読み取れた条件を計画に使います。

`questions` は重複なく1〜8件を受け付けます。全8問の指定例です。

```json
{"connectionId":"00000000-0000-4000-8000-000000000001","questions":["role","projects","people","tasks","routine","rhythm","blockers","tools"]}
```

`speech_enabled` が真なら `POST /v1/mcp/introductions/:id/speech` に `{ question }` または `{ item, text? }` を送れます。ElevenLabs に渡すのは問いか、検査後の答えです。根拠は送りません。Worker は `ELEVENLABS_API_KEY` と本人の同意を確認し、`INTRODUCTION_SPEECH_LIMITER` で利用者ごとに毎分60回に制限します。回答の受け付けにはサーバーの `SUPABASE_SERVICE_ROLE_KEY` が必要です。

受付は開始から30分、未回答の欄を後から尋ねる `followUp: true` は24時間です。最終回答から24時間以内に判断します。`DELETE /v1/mcp/introductions/:id` で閉じたときや、接続・同意の取り消し時に対話本文と根拠を消します。期限を過ぎると読めなくなり、アクセス時か15分ごとの定期処理で削除します。作成した候補、候補に添えた進み具合、反映済みの計画条件は残ります。

### 毎日の準備

プロンプト `daily_preparation` は、毎朝の時刻、タイムゾーン、使う接続を本人に確認してから、AI 自身の定期実行機能を設定する手順です。その機能がない場合は依頼時に実行します。AI は `get_schedule` で今日の準備対象を読み、行動ごとに開始までに資料と下調べをまとめ、`attach_preparation` で届けます。進行中の問いにも答え、`propose_tasks` は本人が許可した範囲でだけ使います。通知はアプリが担当します。

`preparation.session` は任意です。60字以内の `title` と、実際の `url`、`command` の少なくとも一方を付けます。どちらも分からない場合は `session` ごと省きます。

- URL は HTTPS の資料と同じ検査を行い、パス末尾のセッション ID には UUID も使えます。`claude://code/ID` と `codex://threads/ID` も使えます。
- コマンドは200字以内の `claude --resume ID`、`codex resume ID`、`grok --resume ID`、`muse resume ID` です。ID は英数字で始まり、英数字、ピリオド、アンダースコア、ハイフンを使えます。制御文字、別の命令、資格情報を含む入力は受け付けません。

`api` で `npm run check`、`backend` で `sh supabase/tests/run.sh` を実行すると、接続、再送と同時操作、伏せ字、反映先、期限切れ、読み上げ、下準備の権限と互換性をローカルで確認できます。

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
| `POST /v1/ingestions` | `{ text, source: "paste" \| "share", now }` を1回の構造化出力でタスク・予定・前提に分け、`{ tasks, context }` を返します。タスクは Inbox に入ります。同じ計画日に同じ文章を送り直しても増えません。`ai-v2` または `ai-v3` の有効な同意が無ければ 403 `ai_consent_required` です |
| MCP `get_context_request` | 計画に効くのに分からないことを最大5件、質問と見本で返します |
| MCP `share_context` | 1〜20件を確認待ちに入れます。直近24時間で20件までです |
| MCP `list_tasks` の `action_id` | `context` も許可した接続で、未完了かつ資料のない一歩について、親の目標とタスク自体の題名・ゴール・期日・更新日時だけを取得します。無関係な枝や他のタスクを含めません |
| MCP `attach_preparation` | 未完了のタスクか行動に、要約（300字以内）、HTTPS のリンク（5件以内）、任意の作業の再開先を付けます。`/v1/tasks` のタスクと節に `preparation` として返ります |

`share_context`、`attach_preparation`、初回の対話には `context` が要ります。`schedule` のみの接続でこれらを呼ぶと、403 とつなぎ直しに要る範囲を返します。従来の予定の読み取りと候補の追加は続けられます。

一歩を指定した依頼では、取得した `updated_at` を `attach_preparation` の `expected_updated_at` に渡します。タスクが更新されたか、先に資料が届いた場合は `stale` を返して保存しません。従来の版指定なしの呼び出しは同じ対象の資料を置き換えます。接続一覧の `can_prepare` が真の接続だけを下準備に使えます。

検査は `api` で `npm test -- context ingestion task-preparations mcp-oauth mcp-connections`、DB は `sh supabase/tests/run.sh` です。

## Notion の取り込み

本人が接続した Notion の共有範囲で、`GET /v1/notion/sources` はデータベースと単独ページを、`GET /v1/notion/candidates` は取り込み元と未完了の候補をまとめて返します。まとめて調べる対象は最大5データベース・10ページです。個別には `GET /v1/notion/databases/:id/rows` と `GET /v1/notion/pages/:id/rows` を使います。従来の `GET /v1/notion/databases` も使えます。

候補の取り込み元は `sourceType`、`sourceId`、`sourceTitle` で示します。データベース行の `externalId` は `notion:<ページID>`、ページ内の未チェックの To-do は `notion:block:<ブロックID>` です。取り込み済みの ID は除きます。一括取得とページ取得では、探索の上限に達して続きがある場合に `truncated` が真になります。Notion の待ち時間の指定が2秒以下なら最大2回再試行し、続行できないときは `429 notion_rate_limited`、再接続が必要なときは `409 notion_reauthorization_required` を返します。

## 場所の扱い

場所は種類（`home` / `work` / `away` / `other`）と任意の名前（20文字以内）を受け取ります。座標は受け付けません。通話では AI 同意があるときだけ場所の種類を使い、登録名は渡しません。計画の入力（`POST /v1/plan/today`、`POST /v1/calls`）は、予定ごとの `place` と、空き時間にいる場所の `places` を任意で受け取ります。場所の記憶（向く・向かない × 負荷）は時間帯の記憶と同じ帯として配置に効かせ、置いた集中に `where` を付けます。場所が届かないときの案は変わりません。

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

## 余力の推定と計画の代替案

`POST /v1/plan/today` と `POST /v1/calls` は任意の `capacity` 入力を受け付けます。睡眠・回復の目安と本人の申告から、時間・頭・体の余力を要求ごとに計算し、保存しません。計画の応答には段階、根拠、欠けた入力、推定幅の有無だけを返します。旧入力も引き続き利用できます。余力の点数を送らない場合も、睡眠記録がない日は通常と同じ基準で時間帯の負荷を決め、1日の上限は維持します。「間に合う」とするのは作業期限までにすべて配置できた場合だけで、複数日に分ける工程の期限は完了日を示します。

計画は行動の依存関係と日ごとの余力を使って工程の中間期限を逆算し、`decision.milestones` に返します。不足がある場合は入力を変更して再計画し、制約を満たす代替案を `decision.alternatives` に返します。探索が途中のタスク ID は `decision.incompleteAlternativeTaskIds` に締切順で示します。

`rhythm` の `npm run eval` で、金曜締切の計画を条件別に比較できます。比較元のコミットがローカルに必要です。

## 声かけのはしごと通話の頭脳

通話設定に `ladder` を指定すると、予定前と締切に関わる行動の未開始時に、電話・通知・見送りを決めます。声かけは計画日ごとに重複を防ぎ、本人の停止希望、集中、予定、反応履歴に応じて選びます。電話の間隔と上限を守り、出なかった日は通知に切り替えます。Jev の判定が利用できないときも、同じ規則で判断します。開始・応答・見送り理由の記録は利用者ごとの Durable Object で扱い、外部 AI やチームには送りません。`ladder` の詳細な配置を省略した端末でも、DB の合意した開始と次に実行できる行動を使って声かけを予約します。

集中中は、次の行動の促しと締切の相談を保留します。集中を終えてから、声かけの強さと締切に応じて15分または20分待ちます。その間に次の集中を始めた場合は、さらに待ちます。予定前の知らせは、集中中に限り通知に切り替えます。締切当日の必須行動と締切の相談は、通知間隔に重なった場合も45分後まで待って順に知らせます。集中後に待つと締切を越える必須行動だけ、元の時刻に一度通知します。通知の送信に失敗した後の1時間は連絡を保留し、その間に重なった締切当日の必須行動と締切の相談は、保留が明けてから通知します。同じ時刻に重なった連絡は1件ずつ決めます。先頭の連絡を見送っても、残りの連絡は送るか後へ回します。

「今はしない」の後45分間と、通話で電話を控えるよう頼んだ計画日は、電話を通知に切り替えます。電話が切の人が静かな日を頼んだ場合は通知も止めます。頼みを受けた通話の終了応答は、応答の時点でまだ静かな日なら `quietPlanDate` に計画日を返します。本人は `DELETE /v1/calls/quiet` で取り消せます。取り消したあとは、同じ通話の終了を送り直しても静かな日に戻りません。

対応端末では、短い通話の用件と夜の計画の要約を通話開始時に返します。Custom LLM は既定で無効です。有効時は通話ごとの期限付きの印で本人を照合し、計画エンジンの検査を通った候補だけを提案します。通話中に計画は変更せず、本人の合意と確認後に反映します。予定を提案したら返事を待ち、はっきり承諾した案だけを通話後の確認に残します。Custom LLM の応答期限は通常15分、短い電話は3分です。終了時の照合は開始から24時間受け付けます。照合できない案や内容が変わった作業は、確かめたい項目として表示します。Anthropic への通話データの送信は、対応する同意の版が有効になるまで使いません。

## 記憶の分類、分解の検査、下準備の受け取り

本人が承認した進め方と事実を、通話と分解で検索します。時間帯と場所の好みは条件で絞って配置に使います。`contextFor` は目的と出どころを保ち、確認待ちや置き換え済みの記憶を意味検索から除きます。検索状況の `semanticMemoryCount` は埋め込み対象となる種類の件数です。受信箱のタスクは承認後に索引を作ります。記憶の分類と会議の辞退候補一覧は外部 AI を呼ばずに判定し、計画と通話では現行の AI 利用同意がある場合だけ場所の区分を使います。

分解は本人の文脈から成果物と前提を言い直し、先行する行動・省略可否・必要条件を保存します。検査に落ちた場合は一度だけ修正し、直らなければ元の木を残します。`ai-v2` または `ai-v3` の同意があれば、出どころの抜粋を最大400字まで分解に送ります。連絡先・体調・日程に触れる抜粋は送りません。`DECOMPOSITION_EVAL_DIR=<出力先> npm test -- decomposition-eval` で架空の12課題の評価入力を書き出します。Secret Broker 経由で取得した応答を対応する `.response.json` に保存して再実行すると、修正・採点の要求と `scores.json` を生成します。

下準備は接続先の AI が依頼を読み取った時点と、結果を返した時点を区別して表示します。

## ブッチングの負荷と Slack の本人連携

チームの負荷は週ごとの会議時間、期限のある担当タスク、本人が共有した段階から判定します。負荷が高いときは、本人にだけ会議の辞退・日程変更・非同期参加を提案します。無理ぽの送信に成功すると出欠も更新されます。担当の配分では、今週の会議時間、期限の重なり、未完了の件数、本人が共有した段階を使って候補を提案します。今週の依頼を受けきれない場合は、不足件数と、範囲を絞る・期限を相談する案を表示します。担当は本人が引き受けるまで確定しません。負荷が同じ候補では、直近28日の引き受けが少ない人を先にし、同じ種類のタスクを終えた人の一覧を返します。この並べ方は `fm_group_distribution_history` を使うので、API より先にマイグレーションを適用します。

Slack の本人連携は、ブッチングのチーム設定で連携コードを発行し、接続先の Slack で `/butchingu link コード` を実行します。コードは10分間有効で、一度だけ使えます。再発行すると前のコードは無効になります。連携後は Slack から会議の出欠や担当依頼に回答できます。

## 本人のタスクの木をまたぐ関係

`POST /v1/task-links` に `operationId`（UUID）、`from` と `to`（各 `taskId`、任意の `nodeId`、タスクの `updated_at` をそのまま渡す `version`）、`kind`、`evidence` を送ります。`part` と `requires` は作業から成果の完了へ、`before` は前工程の終了から後工程の開始へ向きます。`before` のみ待ち時間 `waitMinutes` を指定できます。

- 本人が両端と関係を明言する場合は `evidence.source` を `owner` にします。`same` の場合は、本人が明言した `occurrence`、`outcomeId`、`acceptance` と工程の場合の `scope` を `evidence.from` と `evidence.to` にそれぞれ入れます。任意の `recipient`、`owner`、`edition` は片側だけにあれば候補に留めます。根拠の記録 ID は操作 ID と共通です。
- 題名や推定に基づく提案は `{"source":"suggestion"}` で候補に限ります。応答は `id` と `state`（`confirmed`、`candidate`、`rejected`）、棄却時は `reason` を含みます。循環や版の競合は 409 です。
- `GET /v1/tasks/:id/links` は本人の関係と現在の版を返します。題名や期限の変更では関係を保ちます。前提の状態は `prerequisite` が `pending`（未達）、`satisfied`（対象の完了を確認済み）、`unknown`（参照先が欠損）です。同一対応の有効時は null です。いずれの状態も後続のタスクを自動で完了しません。
- 工程の追加・並べ替え・再分解で別の木を経由する循環ができる場合は、変更を取り消して 409 `link_cycle` を返します。
- 再分解では参照中の工程とその先行・後続、祖先を残します。本人の根拠が競合して同一対応が候補に戻った間も対象の工程を残します。削除・退避後は関係の `state` を `unknown`、欠けた側の `missing` を true とし、元の ID を残します。`DELETE /v1/task-links/:id` は関係を解除し、矛盾が解消した同一対応を再評価します。
## 朝の予定案

Worker の `MORNING_DRAFT_ENABLED` が `"true"` の環境で使えます。初期値は無効です。停止後も既存の当日案の取得と取り下げは使えます。有効時の `POST /v1/plan/today` は試算のみです。質問回答と通話時の計算も確定配置を更新しません。

本人の認証で `/v1/plan/today` 配下を呼びます。計画日は日本時間の午前4時に切り替わります。変更ごとに新しい UUID を `operationId` に指定し、通信の再試行では同じ本文を使います。

| 操作 | 入力と結果 |
|---|---|
| `GET /proposal` | 当日の `current` を読みます。未作成なら null です |
| `POST /draft` | `day` に従来の日次入力を指定します。案を確認する時間として計算開始を5分先に置きます。作成済みの案を再計算するときは `expected` も渡します |
| `POST /adjust` | 同じ基準時刻の `day`、`expected`、`change` を渡します。`change` は `slotId` と `kind` を持ち、`move` は `start`（日時）、`shorten` は `minutes`、`restore` は元の枠への復元です。短縮分は `remainingMinutes` に残ります |
| `POST /approve` | `day` と `expected` を渡します。本人、入力、保護帯、タスクの版を再検査し、承認版と配置を一括保存します |
| `POST /withdraw` | `date` と `expected` を渡します。`actionId` は工程、`taskId` はタスク全体を対象にし、両方を省略すると当日全体を取り下げます。工程・タスクの取り下げ後は残る枠を再計算してから承認します |

`expected` は直前の応答の `proposalId`、`version`、`inputVersion` です。409 の応答には最新の案 `current` と、提案版・入力版それぞれの変更有無 `changes.proposal`、`changes.inputs` が含まれます。編集後も `approvedSlots` と `approvedVersion` は再承認まで保持します。

個別に約束した開始時刻（`fm_tasks.planned_at`）の着手連絡は、朝の案の作成・編集・承認後も継続します。承認後に追加した約束も対象です。予約時と送信直前にタスクと時刻を照合し、工程・タスク・当日全体の取り下げを優先します。取り下げの保存中も対象の連絡は保留し、対象を特定できない旧予約は確認が取れるまで止めます。朝夕の連絡設定は保持します。

個別の約束がない着手連絡は、承認枠のタスク・工程・開始時刻が一致した場合に限ります。仮案や承認だけで新しい電話は予約しません。DB の配信同期待ちは残ります。503 `day_sync_pending` では同じ本文と操作 ID を再送してください。保存済みなら元の結果を返し、着手連絡の可否は最新の承認枠と取り下げから復旧します。
