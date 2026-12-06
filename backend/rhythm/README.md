# @felsmata/rhythm

FELSMATA の生活リズムのエンジン。今日の予定・睡眠の記録・抱えているタスク・食事の状況から、1日の計画（起床と就寝の目安、食事の時刻、空き時間の使い方、今やること）を作る。Cloudflare Worker から読み込んで使う前提の、ランタイムに依存しない TypeScript。

旧 FELSMATA-app の `packages/felsmata-rhythm` から移した（[目録 B1](../../docs/rebuild/05_legacy-reuse.md)）。根拠の文献は `src/evidence.ts` にある。

## 使い方

```ts
import { buildPlan, openAIChooser, planDateFor, DEFAULT_PROFILE } from "@felsmata/rhythm";

const plan = await buildPlan(
  { date: planDateFor(now, tz), timeZone: tz, now, profile: DEFAULT_PROFILE, events, sleep, tasks, meals },
  openAIChooser({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL }), // 省略するとルールだけで選ぶ
);
```

Worker の `GET /v1/plan/today` は `TodayResponse`（`{ plan, events }`）を返す。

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
| 作業 | 未見積もりは25分。締切の近いタスクから最大50分ずつ割り当て、AI選択後にも残り時間を超えないか確認する。食事・入浴候補・就寝準備を削らない | — |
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
