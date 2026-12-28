# @felsmata/rhythm

FELSMATA の生活リズムのエンジン。今日の予定・睡眠の記録・抱えているタスク・食事の状況から、1日の計画（起床と就寝の目安、食事の時刻、空き時間の使い方、今やること）を作る。Cloudflare Worker から読み込んで使う前提の、ランタイムに依存しない TypeScript。

根拠の文献は [src/evidence.ts](src/evidence.ts) にある。

## 使い方

```ts
import { buildPlan, openAIChooser, planDateFor, DEFAULT_PROFILE } from "@felsmata/rhythm";

const plan = await buildPlan(
  { date: planDateFor(now, tz), timeZone: tz, now, profile: DEFAULT_PROFILE, events, sleep, tasks, meals },
  openAIChooser({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL }), // 省略するとルールだけで選ぶ
);
```

Worker の `POST /v1/plan/today` と `POST /v1/calls` では、`dayAvailability` で生活の時間を除いた空きを求め、`decideDay` で作業を配置する。

## 今日の作業を配置する

[`decideDay(input)`](src/day-engine/decide.ts) は [`EngineInput`](src/day-engine/types.ts) を受け取り、作業枠、次の一手、締切の見通し、保留した行動と合意枠の衝突を返す。現在時刻と各区間の時刻はエポックミリ秒で渡す。各区間は開始を含み、終了を含まない。

- `days[0]` は `planDateFor` で決めた今日。予定・食事・睡眠・前後の余白を除いた空きを `free` に、朝の時点での合計分数を `freeMinutes` に渡す。5分の空きも残す。
- `actions` は未完了の行動を木の順に、締切のないタスクは古い順に渡す。`minutes` は個人の補正を適用した分数。`agreed` に入れるのは本人が時刻を決めた枠だけ。
- `next.kind` が `start` または `wait` なら `next.block` は `blocks` の一片。`part.index` は行動ごとに1から始まり、`part.more` が真なら続きがある。`rest` は `until` まで休み、`wind_down` は寝る準備、`clear` は提案できる作業がない状態。
- `todayMinutes` はそのタスクに今日置いた合計。`usedMinutes` は今日の完了分と全作業枠の合計。期限超過は `overdue` として見通しに残す。
- [`startBy`](src/day-engine/start-by.ts) は、締切の近い順に `notBefore` を締切側から1日ずつ戻して配置し直し、全量が入り、合意を動かさず、ほかの不足が増えない最後の日を返す。今日が最後なら最初の枠に `start_today` が付く。着手済みは `started`、確認できない場合は `unknown` で、どちらも日付は `null`。
- 着手期限の試算は先読みの42日と、延べ120行動分の少ない方を上限にする（最低1回）。30行動なら4回まで。上限で確認できなかった作業は `incompleteStartByTaskIds` でも返す。指定した開始日以降、全行動の残りが元の計画に一致したら以後の配置を再利用する。合意の衝突があった場合や、余力の幅によって配分が変わる場合は最後まで置き直す。
- `days[i].previous` は前回見せた仮の開始。行動と分割番号を照合し、合意を固定したまま各枠の分数と適性の点数が同じなら、前回の時刻に近い案も1回試す。[比較](src/day-engine/stability.ts)では動いた件数、次に移動時間の合計が小さい方を採る。先読み内で開始が変わった枠と同じ日に置けなかった枠を `movedTentativeBlocks` に数え、新規の枠は数えない。

[`compareAnswers(input, questions)`](src/day-engine/answers.ts) の各回答には、回答を反映した `input` を渡す。任意の `applicable(decision)` が偽なら、その回答は採点から外す。例えば、別の作業をずらすとその作業の時間が足りなくなる案を除ける。`ranked` には変化のある質問と回答別の計画が入る。`card` は2点以上、`contact` は3点以上の最上位の1問。候補がなければどちらも `null` になる。

進捗の確認は画面用の2点とする。完了で見通しが改善する場合を `a` とし、3計画日に置いても進みの記録がない場合は `b` として、時刻が変わらなくても分け直しを選べる。行動ごとの試算用の入力は、再計算の上限内で必要になったときに作る。

## ルール

| 決めるもの | ルール | 根拠 |
|---|---|---|
| 翌朝の起床 | 翌日の最初の固定予定 − 支度と移動（既定60分）と、いつもの起床時刻 + ずらしてよい幅（既定60分）の早い方。いつもの起床は直近14日の中央値（3日未満なら 7:30） | Phillips 2017、Smarr & Schirmer 2018 |
| 何時までに寝るか | 翌朝の起床 − 目標睡眠（7時間未満にはしない。既定7時間30分）− 寝つきの余裕（既定15分） | Watson 2015 |
| 寝る準備 | 就寝の60分前。寝不足の翌日（目標より60分以上短い）と朝型の人は30分早める | Chang 2015 |
| カフェイン | 就寝の6時間前まで | Drake 2013 |
| 食事 | 朝は起床30分後（最初の予定に間に合わなければ、さっと食べられるものを）。昼は 11:30〜13:30、夜は 18:00〜20:00 の最初の30分の空き。内容は扱わない | Wehrens 2017 |
| 空き時間 | 起床から寝る準備までの、時間を拘束する予定・食事・入浴候補に埋まっていない20分以上の時間。fixedな終日予定・跨日予定を塞ぎ、終日締切メモは塞がない。新しい候補は現在時刻より前に開始しない | — |
| 入浴・充電 | 就寝90〜120分前に30分枠の入浴候補。予定や食事と重なるなら通話で時刻を相談する。必要な端末がある場合の充電・時計の再装着を併記 | Haghayegh 2019（充電は生活上の提案） |
| 昼寝 | 寝不足の日の 12:00〜15:30 に始まる空き時間で、1日1回、20分 | Brooks & Lack 2006、Van Dongen 2003 |
| 作業 | 木の未完了の行動を深さ優先で並べ、1個につき25分の集中枠を仮置きする。締切までの日数、空き、休憩、1日の上限から日別の個数を決める。食事・入浴候補・就寝準備を削らない | — |
| 散歩 | 軽い散歩20分、睡眠不足傾向の日は疲れを確認する10分候補。夜も一律に排除せず就寝準備の前まで。現在の天気が古い・欠測なら外の様子を確認する | Stutz 2019、Craven 2022（時間は製品初期値） |
| 今やること | 就寝後・深夜 → 寝よう／寝る準備の時刻後 → 寝る準備／今の空き時間の提案／前後30分の食事／次の提案 | — |

睡眠の基準は過去14日以内の有効な記録から作る。`healthObservedAt` が新しくても、過去の夜を昨夜の睡眠として扱わない。昨夜が未取得なら不足時間を推定せず、`contextFreshness.sleep` と `questions` で確認を促す。`weather.observedAt` は元の観測時刻で、2時間を鮮度の初期基準にする。同期や再取得だけで更新しない。気圧・湿度から不調の原因を断定しない。

`questions` は追加着信の指示ではなく、次の1〜3分の通話で選ぶ確認候補。長い予定の合間、食事枠の不足、入浴、古い健康・天気を扱う。`bath` / `charge` / `reattach` は追加の `ActionKind`。充電不足や浴槽・時計の所有を推測しない。

空き時間ごとの候補から1つを選ぶのは AI（`SlotChooser`）。AI には候補の種類を選ばせるだけで、文章は作らせない。AI が使えない・候補にない答えを返したときは、ルールの優先度で選ぶ。

## 開発

```bash
npm install
npm test          # vitest
npm run typecheck
UPDATE_FIXTURES=1 npm test   # fixtures/today-response.json を作り直す（iOS のテストも読む）
```

固定した乱数による500件を含む配置のテストは `npm test -- test/day-engine` で実行する。
`node_modules/.bin/vite-node test/day-engine/report.ts` は架空の5場面と30行動・14日分の処理時間を JSON で出力する。100回の準備運転後、入力作成と結果の検査を計測から外し、100回ずつ5組で `decideDay` の中央値、95パーセンタイル、最大値をミリ秒で示す。
