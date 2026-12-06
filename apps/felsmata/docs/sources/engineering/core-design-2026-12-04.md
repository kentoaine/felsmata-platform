# コア機能設計書：睡眠・余暇を守る計画（生活防衛レイヤー）

2026-12-04 / 対象: `origin/main` e1a8bf9 / 実装ブランチ: `feat/core-life-defense`（1 PR）

仕様の出典は要件定義書 v1.0（2026-12-03、以下「v1.0」）。現行の正は `docs/product/felsmata-mvp-requirements.md` v1.4。本書は v1.0 の中核のうち、現行コードに欠けている計画ロジックを、今夜実装してテストで証明できる範囲に限って定める。

## 1. 目的と範囲

### 1.1 目的

締切が迫っても睡眠と自由時間を削らない計画を作る。入り切らないときは、不足分数と調整の候補を本人に見せる。

今回足すのは次の4点。

1. 余暇の下限と余白を、作業を置けない時間として既存の配分に効かせる。
2. 当日の体調の材料（睡眠・HRV・安静時心拍・本人の申告）から容量係数を出し、当日の作業量と負荷の高い作業の配置に反映する。
3. 締切ごとの「必要分 ÷ 保護後の可処分分」から、余裕が少ない状態と破綻を判定する。
4. 破綻時に、縮小・延期・辞退の候補を、実際の配分器で効果を確かめた上で提示する（送信はしない）。

### 1.2 v1.0 項目との対応

| ID | 項目 | 区分 | 内容・理由 |
|---|---|---|---|
| PL-07 | 体調考慮 | 今回実装 | 容量係数、負荷4〜5の作業の当日回避（3.1、3.3） |
| PL-12 / CX-17 | 余暇・個人予定の保護 | 今回実装 | 1日の自由時間の下限。個人予定を塞ぐ処理は既存（`busyBetween`） |
| PL-13 | バッファ | 今回実装 | 可処分時間の10%を計画に使わない（3.2） |
| PL-24 / BT-01 | キャパオーバー検出、総工数と可処分時間の比較 | 今回実装 | 締切ごとの比と3段階の判定（3.4） |
| BT-03 | キャパオーバー予兆（P1） | 今回実装 | 判定 `tight`。PL-24 と同じ計算で出るため含める |
| BT-05 / BT-07 / PL-25 | 欠席延期・締切変更の提案（P1） | 今回実装（提示のみ） | 候補の生成と表示。文面生成・送信はしない |
| YR-07 | 予兆→本人判断→承認後の出欠変更・送信 | 一部実装 | 予兆と候補の提示まで。出欠変更・送信は対象外 |
| HL-05 / HL-09 / HL-07 | 平常時比較、HRV個人基準、安静時心拍 | 今回実装 | 日次値を本人の過去13日の中央値と比べる（3.1） |
| HL-11 / HL-13 | 主観疲労、主観による補正 | 今回実装 | 本人が数値で答えた当日の記録だけを使う。新しく尋ねない |
| HL-18 / YR-02 | 欠測の扱い、生体欠損日の計画継続 | 今回実装 | 欠測は係数を下げず、欠測として返す。異常検知は対象外 |
| EX-15 | 健康を犠牲にした作業抑制 | 今回実装 | 係数は1.0を超えない。入らない分は睡眠・余暇へ回さず不足として出す |
| UI-03 / UI-11 | コンディション、キャパオーバーリスク | 今回実装 | 予定タブに1枚のカード（6章） |
| PL-01〜04 | 締切逆算、固定予定回避、工数枠、複数日分散 | 既存で充足 | `allocateDeadlines`、`freeIntervals`、`dailyShares` |
| PL-10 / PL-11 | 睡眠時間確保、食事休息 | 既存で充足 | `sleepWindow`、`mealTimes`、`resolveAdjustedDay` の `allocationEnd` |
| PL-16 / PL-17 | 緊急・遅延の再配置 | 既存で充足 | タスク保存のたびに `plan.refresh` で全体を再計算 |
| PL-19 | 本人修正の固定 | 既存で充足 | `pinnedSlots`、`futureAvailability.reserved` |
| TM-01 / 02 / 06 / 14 / 18 | 基本属性、状態、見積、実作業、優先度 | 既存で充足 | `felsmata_tasks`。エネルギー要求は既存の `load_rating`（1〜5）を使う |
| CX-01 / 03 / 05 | Google Calendar、授業会議、空き時間 | 既存で充足 | 読み取り専用 |
| HL-01〜03 / HL-06 | 睡眠、HRV取得 | 既存で充足 | `felsmata_health_daily` |
| TM-10 / TM-11 | 締切変更可否、分割可否 | 対象外 | 保存先が main にない。`felsmata_save_user_task` は #44 の版が本番適用済みで、main から変えると本番を巻き戻す。#44 マージ後に扱う |
| TM-05 / PL-05 | 依存関係（P1） | 対象外 | #44 が `prerequisites` 列と循環検査を持つ。重複実装しない |
| TM-04、最小ブロック | サブタスク、作業1枠の長さ | 対象外 | #44 が `steps` と `preferredWorkBlockMinutes` を持つ |
| PL-21 | カレンダー反映 | 対象外 | Calendar 書き込みは今回禁止。MVP v1.4 も読み取り専用 |
| BT-08〜10 | 辞退文生成、承認、Slack・メール | 対象外 | 外部送信は今回禁止 |
| YR-11 | 医療相談の勧奨 | 対象外 | 「異常傾向」の定義と文言が未決（9.2） |
| CX-02 / ON-01 | Apple Calendar、Apple 認証 | 対象外 | 新しい連携。コアのロジックではない |
| PL-08 / 09 / 14 / 15 / 26 | 移動、場所機材、連続回避、切替、再配置抑制（P1） | 対象外 | P0 のコアを先に終える |
| §5 / §6.2 | Python、OR-Tools CP-SAT | 対象外 | 新しいサーバー基盤は今回禁止。決定的な TypeScript で実装する |

## 2. 現状調査の結果

### 2.1 配分ロジックの正は TypeScript

| 役割 | 場所 | 関数 |
|---|---|---|
| 睡眠窓 | `packages/felsmata-rhythm/src/sleep.ts` | `sleepWindow`、`sleepDebt`、`lastNight` |
| 食事・入浴・作業終了時刻 | `src/day.ts`、`src/adjustments.ts` | `mealTimes`、`resolveAdjustedDay`（`allocationEnd`） |
| 当日の空き | `src/slots.ts` | `freeIntervals`（20分以上の空き） |
| 7日の締切配分 | `src/deadlines.ts` | `allocateDeadlines`（締切順、日ごとに均等、`unplacedMinutes`、`competingWork`） |
| 1日の計画 | `src/plan.ts` | `buildPlan`、`futureWorkday`、`workingIntervals` |
| 翌日以降の空き | `apps/felsmata-worker/src/deadline-forecast.ts` | `deadlineAvailability`（最長7暦日、日ごとに `futureWorkday`） |
| 実行と公開 | `apps/felsmata-worker/src/planning.ts` | `generateTodayPlan`（`GET /v1/plan/today` と `plan.refresh`） |
| 体調の集約 | `apps/felsmata-worker/src/health-context.ts` | `loadHealthHistory`、`buildHealthContext` |

iOS の `native/ios/FELSMATA/Plan/DeadlineAllocation.swift` は `Decodable` と表示（`DeadlineAllocationView`、`DeadlineShortageChoices`）だけで、配分の計算を持たない。`Today/TodayResponse.swift` が Worker の応答を読み、`Plan/PlanView.swift` が表示する。

**正の実装場所は `packages/felsmata-rhythm`。** 今回のロジックはすべてここに置き、Swift 側には計算を書かない。

### 2.2 データの流れ

```
HealthKit → iOS DailyHealth → POST /v1/health/daily → felsmata_health_daily（14日）
Google Calendar（読み取り）→ UserScheduler.calendarSnapshot
felsmata_tasks / felsmata_records
        ↓ loadDayInputs（day.ts）、deadlineAvailability（deadline-forecast.ts）
generateTodayPlan → buildPlan（rhythm）→ RhythmPlan
        ↓ saveDailyPlan（dailyPlanRow が選んだ列だけ保存）、putPlanIfCurrent（DO キャッシュ）
GET /v1/plan/today → iOS TodayResponse → TodayPlan → PlanView
```

### 2.3 v1.0 との差分

| v1.0 の要求 | 現状 | 差分 |
|---|---|---|
| 最低睡眠をハード制約 | 実装済み。作業は起床から `allocationEnd` まで | なし |
| 余暇をハード制約 | 個人予定は塞ぐ。予定のない自由時間は全部が作業候補 | 下限がない |
| バッファ | なし | 未実装 |
| 体調考慮 | 寝不足60分以上で昼寝候補・就寝準備30分前倒し・散歩10分。作業量は変わらない | 作業量と重い作業に効かない |
| HRV・安静時心拍の個人基準比 | 日次値をサーバーに保存。計画には未使用。端末の `StressSignal` は着信判断用 | 計画に未接続 |
| キャパオーバー検出 | タスクごとの `unplacedMinutes` と保留候補（`competingWork`） | 全体の比・段階・保護後容量の表示がない |
| ブッチング候補 | 「ほかの課題を保留」だけ | 縮小・延期・辞退がない |
| 解なしの明示、理由、不足工数 | `reason` に「あと◯分入りません」 | 候補の効果が示されない |

`src/model.ts`（Planning v2 の境界型、`PlanTask` など）は `test/model.test.ts` 以外から参照されていない。稼働中の契約は `TaskItem` なので、今回は `TaskItem` を拡張し、3つ目のタスク型は増やさない。

## 3. 各機能の仕様

時刻はエポックミリ秒で計算し、入出力はオフセット付き ISO 8601（既存の `time.ts` の `parse` / `iso`）。乱数・現在時刻の直接参照は使わない。

### 3.1 体調の容量係数（`src/condition.ts`）

```ts
export interface ConditionSignals {
  /** 当日の日次 HRV（SDNN, ms）と、前日までの13日以内の日次値。 */
  hrv: { today: number | null; baseline: number[] };
  /** 当日の安静時心拍（bpm）と、前日までの13日以内の日次値。 */
  restingHr: { today: number | null; baseline: number[] };
  /** 計画日に本人が数値で答えた疲れ・眠気の大きい方（1〜5）。なければ null。 */
  selfRating: number | null;
}
export interface ConditionInput extends ConditionSignals {
  /** 昨夜の目標との差（分）。昨夜の睡眠が未確認なら null。 */
  sleepDebtMinutes: number | null;
}
export type ConditionBasis = "sleep_short" | "hrv_below_usual" | "resting_hr_above_usual" | "self_report_tired";
export type ConditionMissing = "sleep" | "hrv" | "resting_hr";
export interface ConditionCapacity {
  /** 0.6〜1.0、0.05刻み。 */
  factor: number;
  basis: ConditionBasis[];
  missing: ConditionMissing[];
  selfReported: boolean;
}
export function conditionCapacity(input: ConditionInput): ConditionCapacity;
```

算出式（整数の百分率で計算し、最後に100で割る）。

| 材料 | 条件 | 減点 |
|---|---|---|
| 睡眠 | 不足 60分未満 / 60〜119分 / 120分以上 | 0 / 10 / 20 |
| HRV | 当日 ÷ 基準中央値が 0.85超 / 0.70超〜0.85以下 / 0.70以下 | 0 / 5 / 10 |
| 安静時心拍 | 当日 − 基準中央値が 5未満 / 5以上10未満 / 10以上（bpm） | 0 / 5 / 10 |
| 本人の申告 | 1〜3 / 4 / 5 | 0 / 10 / 20 |

```
体の減点 = 申告あり ? 申告の減点 : max(HRVの減点, 安静時心拍の減点)
factor   = (100 − 睡眠の減点 − 体の減点) / 100      // 最小 0.60、最大 1.00
```

- HRV と安静時心拍は同じ日の同じ状態を映すので、足さずに大きい方を採る。
- 申告がある日は、心拍・HRV の比較を使わない（本人の申告を優先。値が1〜3なら体の減点は0）。
- 係数は1.0を超えない。調子が良い日に作業を増やさない。
- 欠測の扱い: 睡眠が `null`、当日値が `null`・非有限・0以下、基準が7日未満、基準中央値が0以下のときは、その材料の減点を0にして `missing` に入れる。全材料が欠測なら `factor = 1`、`basis = []`。
- `selfRating` が1〜5の整数でなければ申告なしとして扱う。

数値の根拠。

- 睡眠の60分境界は既存の製品境界（`slots.ts` の昼寝、`sleep.ts` の就寝準備前倒しが `debt >= 60`）に合わせた。
- HRV の0.70は既存の `StressSignal.comparisons`（中央値の70%）に合わせた。0.85は初期値。
- 安静時心拍の5・10 bpm、各減点の幅、基準7日は初期値。
- いずれも臨床的な閾値ではない。`condition.ts` の先頭に定数としてまとめ、変更可能にする。

計算量: 中央値の整列で O(b log b)、b ≤ 13。

### 3.2 空き時間の保護（`src/protection.ts`）

```ts
export interface ProtectionPolicy {
  /** 1日に空けておく自由時間（分）。 */
  leisureMinutes: number;
  /** 見積もりの外れに備えて計画に使わない割合（0〜1未満）。 */
  bufferRatio: number;
  /** 当日の体調の材料。翌日以降の計算では渡さない。 */
  signals?: ConditionSignals;
}
export interface ProtectedDay {
  work: Interval[];      // 作業を置いてよい時間
  leisure: Interval[];   // 自由時間として空ける時間
  margin: Interval[];    // 余白（バッファと体調による控えめ分）
  workMinutes: number;   // work のうち from 以降の分数
}
export function protectFree(free: Interval[], policy: ProtectionPolicy, factor: number, from: number): ProtectedDay;
```

`free` は既存の `freeIntervals` の結果（睡眠・固定予定・食事・入浴候補・本人が確定した枠を除いた20分以上の空き）。

手順。

1. 開始可能時刻 `open = ceilTo(from, 5)`。各区間の対象部分は `[max(start, open), end)`。対象部分が20分未満の区間は数えず、そのまま `work` に返す（既存の配分器も当日の20分未満の空きを使わない）。
2. `total` = 対象部分の分数の合計。
3. `leisure = min(leisureMinutes, total)`。
4. `usable = floor((total − leisure) × factor百分率 × (100 − buffer百分率) / 10000)`、`cut = total − leisure − usable`。
5. 対象区間を時刻の遅い方から順に、まず `leisure` 分、続けて `cut` 分を末尾から切り取る。切り取った部分をそれぞれ `leisure`、`margin` に記録する。
6. 切り取り後の終了時刻を5分単位に切り下げる。対象部分の残りが20分未満になった区間は、残り全部を `margin` に入れる。
7. `margin` と `leisure` は隣り合う区間をまとめて時刻順に返す。区間の開始時刻は変えない（過ぎた時間の表示を変えないため）。

遅い時刻から空けるのは、夜を作業で埋めないため。20分は `slots.ts` の `MIN_SLOT_MINUTES` と同じ値で、定数 `MIN_WORK_MINUTES` として `protection.ts` に置く。

初期値: `leisureMinutes = 60`、`bufferRatio = 0.1`。根拠はなく初期値。Worker の定数で変更可（9.2）。

計算量: O(n)、n は当日の空き区間数。

### 3.3 負荷の高い作業の当日回避（`src/protection.ts`）

```ts
export function deferHeavyToday<T extends { allocations: { unplacedMinutes: number }[] }>(
  tasks: TaskItem[], factor: number, run: (todayTasks: TaskItem[]) => T | undefined,
): { tasks: TaskItem[]; forecast: T | undefined; deferred: string[] };
```

- 対象: `factor <= 0.80` の日の、`load >= 4` のタスク。4〜5を高負荷とする区分は既存の `felsmata_productivity`（`high_load`）と同じ。0.80は初期値。
- 手順: 対象を「締切の早い順、締切なしは最後、同着は id 順」に1件ずつ試す。そのタスクを今日の自動割当から外して `run` を実行する。どのタスクの `unplacedMinutes` も増えなければ採用し、増えるなら今日に残す。
- `run` が `undefined`（締切配分なし）のときは、対象をすべて外す。
- 対象がない・係数が0.80超のときは、`run(tasks)` を1回だけ呼び、`deferred = []`（既存と同じ動作）。
- `run` は `allocateDeadlines` の第5引数 `automaticTasks` を差し替えて呼ぶ。既存の仕組み（自動割当の対象外は今日の上限が0）を使うので、配分器の中身は変えない。

計算量: 配分器の実行が最大 H+1 回（H は対象件数、タスクは最大50件）。

### 3.4 破綻検知（`src/overload.ts`）

```ts
export type LoadLevel = "ok" | "tight" | "overload" | "not_assessed";
export interface LoadCheckpoint {
  dueAt: string; taskIds: string[];
  requiredMinutes: number; availableMinutes: number;
  /** 小数2桁。可処分が0なら null。 */
  ratio: number | null;
}
export interface LoadAssessment {
  level: LoadLevel;
  ratio: number | null;
  critical: LoadCheckpoint | null;
  checkpoints: LoadCheckpoint[];
  shortageMinutes: number;
  shortTaskIds: string[];
  unassessedTaskIds: string[];   // 締切が確認範囲（最長7暦日）より先
  overdueTaskIds: string[];
}
export function assessLoad(args: {
  now: number; knownThrough: number; tasks: TaskItem[];
  capacity: { start: number; end: number }[];
  held: { taskId: string; start: number; end: number }[];
  allocations: DeadlineAllocation[] | undefined;
}): LoadAssessment;
```

タスクの分類（残り0分以下と締切なしは対象外）。

- 締切 ≤ `now`: `overdueTaskIds`
- 締切 > `knownThrough`、または `allocations` が `undefined`: `unassessedTaskIds`
- それ以外: 判定対象

判定の式。判定対象の締切時刻を早い順に d₁ < d₂ < … とする。

```
必要分   D(dₖ) = Σ 締切 ≤ dₖ の判定対象の残り分（切り上げ）
可処分分 C(dₖ) = capacity ∩ [now, dₖ) の分数
               + held のうち締切 ≤ dₖ のタスクの枠 ∩ [now, dₖ) の分数
比       r(dₖ) = D(dₖ) / C(dₖ)
ratio    = max r(dₖ)（同じ値なら早い締切を critical にする）
shortageMinutes = Σ allocations[i].unplacedMinutes（horizonComplete かつ 締切 > now）
```

`capacity` と `held` は、配分器が配分を始める前の空きと、タスクに確保済みの枠（`allocateDeadlines` の戻り値に追加、5章）。保護後の空きから作るので、C は「睡眠・余暇・余白・体調を守った後の可処分時間」になる。

段階。

| level | 条件 | 意味 |
|---|---|---|
| `overload` | `shortageMinutes > 0` | 破綻。保護を守ると締切までに入らない |
| `tight` | 上記以外で `D×100 ≥ 85×C` の締切がある（C=0 かつ D>0 を含む） | 余裕が少ない（予兆） |
| `ok` | 上記以外。判定対象も未判定もない場合を含む | 入る |
| `not_assessed` | 判定対象がなく、未判定がある | カレンダー未確認、または締切が7日より先 |

- 1.0（破綻）は数学的な境界。分割できる作業を締切順に処理する場合、全締切で D ≤ C であることが収まる必要十分条件になる。
- 0.85（予兆）は初期値で、定数 `TIGHT_RATIO` で変更可。
- 不足分数は公開する `deadlineAllocations` の `unplacedMinutes` だけを正とし、独自の配置計算を持たない。既存カードの「あと◯分入りません」と必ず一致する。
- 確認範囲は既存の最長7暦日（`deadlineAvailability`）を変えない。

計算量: O(T log T + T×I)。T ≤ 50、I は区間数。

### 3.5 ブッチング候補（`src/butching.ts`）

```ts
export type ButchingCandidate =
  | { kind: "reduce_scope"; taskId: string; minutes: number; resolvesMinutes: number }
  | { kind: "extend_deadline"; taskId: string; days: number; newDueAt: string; resolvesMinutes: number }
  | { kind: "decline_event"; eventId: string; start: string; end: string; resolvesMinutes: number };
export function butchingCandidates(args: {
  now: number; timeZone: string; knownThrough: number;
  tasks: TaskItem[]; events: CalendarEvent[]; allocations: DeadlineAllocation[];
  whatIf: (tasks: TaskItem[]) => DeadlineAllocation[];
}): ButchingCandidate[];
```

`level === "overload"` のときだけ生成する。不足タスク = `horizonComplete` かつ `unplacedMinutes > 0` かつ締切 > `now` の配分。S = その合計。

| 種類 | 生成規則 | `resolvesMinutes` |
|---|---|---|
| 縮小 `reduce_scope` | 不足タスクごとに1件。`minutes` = そのタスクの不足分 | 同じ値 |
| 延期 `extend_deadline` | 締切の早い不足タスク3件まで。n = 1〜6日を順に試し、新しい締切（同じ壁時計時刻）が `knownThrough` を超えたら打ち切る。`whatIf` で配分し直し、①そのタスクの不足が0、②不足合計が減る、③他のタスクの不足が増えない、を満たす最小の n を採用 | S − 延期後の不足合計 |
| 辞退 `decline_event` | 開始 > `now`、終日でない、分類が `work`、開始より後に締切のある不足タスクがある予定。空く分 = 予定のうち、該当する不足タスクの最も遅い締切までの分数 | min(空く分, 該当する不足タスクの不足合計) |

- 延期の `whatIf` は公開した配分と同じ条件（選ばれた今日の作業枠を確保済みとして渡す）で `allocateDeadlines` を呼ぶ。効果を確かめられない延期は出さない。
- 辞退は上限の見積もり。授業（`class`）、個人予定（`personal`）、研究室（`lab`）、食事、移動、不明は候補にしない。
- 辞退の対象は `RhythmInput.events`（今日と明日）にある予定だけ。3日目以降の予定はエンジンに渡っていないため出ない。
- 既存の「ほかの課題を保留」（`competingWork` と `DeadlineShortageChoices`）はそのまま残し、ここでは重複して出さない。

並び順（上から）。

1. 不足を全部解消できるもの（`resolvesMinutes >= S`）が先
2. 種類: 縮小 → 延期 → 辞退（自分だけで決められる順、相手への影響が小さい順）
3. `resolvesMinutes` の大きい順
4. `taskId` / `eventId` の昇順

先頭5件まで返す。計算量: 配分器の実行が最大18回（3タスク×6日）。

### 3.6 出力（`src/defense.ts`）

```ts
export interface ProtectedBlock { kind: "sleep" | "leisure" | "margin"; start: string; end: string }
export interface LifeDefense {
  policy: { leisureMinutes: number; bufferRatio: number };
  condition: ConditionCapacity;
  /** 今日、作業を置かない時間。時刻順。sleep は就寝の目安から翌朝の起床の目安まで。 */
  protectedToday: ProtectedBlock[];
  deferredHeavyTaskIds: string[];
  load: LoadAssessment;
  butching: ButchingCandidate[];
}
```

`RhythmPlan.lifeDefense?: LifeDefense` として返す。測定値（HRV・心拍の数値）、予定名、タスク名は含めない。`RhythmInput.protection` がなければ `lifeDefense` は付かず、計画は現行と同じになる。

状態遷移はない。計画を作るたびに全体を計算し直す（既存の `plan.refresh` と同じ）。

### 3.7 制約の一覧

| 区分 | 制約 | 実装 |
|---|---|---|
| ハード | 睡眠窓（就寝準備〜起床）に作業を置かない | 既存 |
| ハード | 時間を拘束する予定・食事・入浴候補と重ねない | 既存 |
| ハード | 本人が確定した枠を動かさない | 既存 |
| ハード | 締切より後に置かない、同じ時間を二重に使わない | 既存 |
| ハード | 1日 `leisureMinutes` の自由時間に作業を置かない | 今回 |
| ハード | 余白と体調で控える分に作業を置かない | 今回 |
| ソフト | 負荷4〜5の作業を、係数0.80以下の日に置かない（締切に入らなくなるなら置く） | 今回 |
| ソフト | 日ごとの作業量を均す | 既存（`dailyShares`） |

配置の優先順は既存のまま（締切の早い順 → `priority` の小さい順 → id 順）。v1.0 の重み付き目的関数は導入しない（9.1）。

## 4. データモデル

- **Supabase: 変更しない。** 本番 DB には #44 の4件が適用済みで、main のマイグレーションより進んでいる。今回のロジックは既存列（`felsmata_tasks.load_rating`、`felsmata_health_daily.hrv_sdnn_ms` / `resting_hr_bpm`、`felsmata_records` の `condition`）だけを読む。
- **GRDB: 変更しない。** 端末の GRDB は `Memory/LocalMemoryStore.swift` の `local-memory-v1` だけで、計画のデータは端末に保存していない。今回も保存しない。
- **Supabase への保存: 増えない。** `dailyPlanRow`（`day.ts`）は列を選んで保存するため、`lifeDefense` は DB に入らない。Durable Object の計画キャッシュと API 応答にだけ含まれる。
- **型の追加（`src/types.ts`）**
  - `TaskItem.load?: number` — 本人が答えた予想負荷1〜5。未回答は省略し、時間から推定しない。
  - `RhythmInput.protection?: ProtectionPolicy`
  - `RhythmPlan.lifeDefense?: LifeDefense`
- **Worker の設定**: `LIFE_DEFENSE_ENABLED`（`env.ts`、`wrangler.toml`、既定 `"false"`）。`SPLIT_VOICE_ENABLED` と同じ書き方。

## 5. 既存コードの拡張計画

### 5.1 新規ファイル

| ファイル | 責務 |
|---|---|
| `packages/felsmata-rhythm/src/condition.ts` | 容量係数（3.1） |
| `packages/felsmata-rhythm/src/protection.ts` | 空きの保護、重い作業の当日回避（3.2、3.3） |
| `packages/felsmata-rhythm/src/overload.ts` | 破綻検知（3.4） |
| `packages/felsmata-rhythm/src/butching.ts` | 調整候補（3.5） |
| `packages/felsmata-rhythm/src/defense.ts` | `LifeDefense` の型と組み立て |
| `apps/felsmata-worker/src/life-defense.ts` | 方針の定数、DB の行から `ConditionSignals` と `load` を作る |
| `native/ios/FELSMATA/Plan/LifeDefense.swift` | `Decodable` と表示用の文言 |
| `native/ios/FELSMATA/Plan/LifeDefenseCard.swift` | カードの SwiftUI |
| テスト各種 | 7章 |

iOS の新規ファイルは XcodeGen がフォルダごと取り込むので、`project.yml` は変更しない。

### 5.2 既存ファイルへの差し込み

| ファイル | 変更 | #44 / #45 との関係 |
|---|---|---|
| `rhythm/src/types.ts` | 先頭に `import type` 1行。`TaskItem` の末尾（`priority?` の後）に `load?`。`RhythmInput` の末尾（`adjustments?` の後）に `protection?`。`RhythmPlan` の末尾に `lifeDefense?` | #44 は `TaskItem` の `remainingMinutes` 直後、`RhythmInput` の `healthObservedAt` 直後、`SlotCandidate` を変更。位置を離してあるので自動マージできる見込み |
| `rhythm/src/deadlines.ts` | 確保済みの枠を空きから除いた直後に `const capacity = pool;`。戻り値を `{ todayWork, allocations, capacity, held: fixed }` に | #44 は引数の行と `dailyShares` の行を変更。重ならない |
| `rhythm/src/plan.ts` | ①`workingIntervals` が `protection` のあるとき `protectFree(...).work` を返す。②`buildPlan` の配分呼び出しを `deferHeavyToday` 経由にし、今日の自動割当タスクを差し替える。③戻り値に `lifeDefense` を足す | **#44 と衝突する**（51〜62行の `allocate` と `forecast`、戻り値の周辺）。後からマージする側が両方を残す。意味の統合は9.1の6 |
| `rhythm/src/index.ts` | `export * from "./model.js";` の次の行に、`condition` / `protection` / `overload` / `butching` / `defense` の型と `conditionCapacity` の export | #44 は6行目だけ変更。重ならない |
| `worker/src/env.ts`、`wrangler.toml` | `LIFE_DEFENSE_ENABLED` | #44 は触らない |
| `worker/src/deadline-forecast.ts` | `deadlineAvailability` に任意の第5引数 `protection`（`signals` なし）。日ごとの `input` に入れる | #44 は触らない |
| `worker/src/planning.ts` | ①先頭に import 1行。②`deadlineAvailability(...)` に方針を渡す。③`buildPlan` の入力の `futureAvailability,` の後に `tasks: withTaskLoad(inputs.tasks, tasks), protection,`。④カレンダー未確認の分岐で `delete plan.lifeDefense;` | #44 は同じ関数の8か所を変更。③は #44 の追加行と1行しか離れておらず、衝突しうる。両方の行を残せば解消する |
| `ios/Today/TodayResponse.swift` | `Plan` に `var lifeDefense: LifeDefense? = nil`。`TodayPlan.init(_:)` の最後の引数に `lifeDefense: plan.lifeDefense` | #44 は `Candidate` に1行。重ならない |
| `ios/Today/TodayPlan.swift` | `TodayPlan` の最後のプロパティとして `var lifeDefense: LifeDefense? = nil` | #44 は128行以降を変更。重ならない |
| `ios/Plan/PlanView.swift` | `PlanDashboard.content` の `deadlineCard` の直前に1行（6章） | **#44・#45 と衝突する**（#44 が同じ `VStack` を並べ替え）。1行なので、マージ後の `deadlineCard` の直前に置き直す |

触らないもの: `native/ios/FELSMATA/Home/` 以下、`RootView.swift`、`AppModel.swift`、`project.yml`、`Info.plist`、`docs/engineering/user-setup-checklist.md`、`AGENTS.md`、`supabase/`、`packages/felsmata-rhythm/README.md`（#44 が変更中。ルール表への追記は #44 マージ後）、`slots.ts`、`adjustments.ts`、`day.ts`（Worker）、`task-context.ts`。

### 5.3 `plan.ts` の変更の形

```ts
// workingIntervals: 空きを作った後に保護する
const free = freeIntervals(input, resolved.window.wakeToday, resolved.allocationEnd, resolved.meals, reserved);
if (!input.protection) return { intervals: free };
const shield = dayShield(input, resolved.window, free);   // defense.ts。係数と ProtectedDay を返す
return { intervals: shield.day.work, shield };
```

- 係数の睡眠の材料は `resolved.window.wakeTodayActual ? resolved.window.debt : null`（昨夜の記録があるときだけ不足分を使う）。
- 保護の `from` は `parse(input.now)`。翌日以降の `futureWorkday` では、その日の0時が渡る。
- `futureWorkday` は `intervals` をそのまま使う。`deadline-forecast.ts` が `signals` なしの方針を渡すので、翌日以降は係数1.0で余暇と余白だけが効く。

```ts
// buildPlan: 配分を deferHeavyToday 経由にする
const base = automaticAllocationInput(input);
const allocateWith = (todayTasks, current, fixed, automatic?, all = input.tasks) =>
  allocateDeadlines({ ...input, tasks: all }, current, window.wakeTomorrow, timedWork(fixed), todayTasks, automatic && timedWork(automatic));
const conditioned = deferHeavyToday(base.tasks, shield?.condition.factor ?? 1,
  tasks => input.futureAvailability ? allocateWith(tasks, intervals, pins) : undefined);
const automaticInput = { ...base, tasks: conditioned.tasks };
const forecast = conditioned.forecast;
// …既存の buildSlots / applyChoices / reconcileTaskAllocations …
const final = forecast && allocateWith(automaticInput.tasks, [], slots, automatic);
const deadlineAllocations = final?.allocations;
const lifeDefense = shield && buildLifeDefense({ input, shield, window, forecast, deadlineAllocations,
  deferred: conditioned.deferred,
  whatIf: all => allocateWith(automaticInput.tasks, [], slots, automatic, all).allocations });
```

`buildLifeDefense` は、`forecast` の `capacity` / `held`（選択前の保護後の空き）で比を、`deadlineAllocations`（公開値）で不足分数を計算する。`forecast` が `undefined` のときは `allocations: undefined` として `assessLoad` を呼ぶ。

### 5.4 Worker の変更の形（`life-defense.ts`）

```ts
export const LIFE_DEFENSE_POLICY = { leisureMinutes: 60, bufferRatio: 0.1 };
export function lifeDefenseEnabled(env: Env): boolean;                       // env.LIFE_DEFENSE_ENABLED === "true"
export function conditionSignals(health: HealthHistoryRow[], facts: Row[], date: string, timeZone: string): ConditionSignals;
export function withTaskLoad(tasks: TaskItem[], rows: Row[]): TaskItem[];
```

- `conditionSignals`
  - `today` は `local_date === date` の行の値。
  - `baseline` は `date−13 ≤ local_date < date` の有限な正の値。
  - `health` は `loadHealthHistory` が承認済みの取得元だけに絞った行（`inputs.health`）を使う。HRV は既存の方針どおり SDNN だけで、既知の Oura 由来は入っていない。
  - `selfRating` は `facts` の `kind === "condition"`、`source` が `call` か `user`、`recorded_at` の現地日付が `date` の最新1件から、`fatigue` と `sleepiness`（1〜5の整数）の大きい方。
- `withTaskLoad` は `TASK_COLUMNS` で取得済みの `tasks` 行の `load_rating` を id で引き、1〜5の整数のときだけ `load` を付ける。
- フラグが `false` のときは `protection` を渡さない。計画は現行と完全に同じになる。
- 外部 AI（`contextualChooser`）には `protection` も `lifeDefense` も渡さない。

## 6. UI（最小限）

予定タブ（`PlanDashboard.content`）の `deadlineCard` の直前に、1枚のカードを足す。`plan.lifeDefense` がないときは何も出さない。Home は変更しない。

```swift
if let defense = plan?.lifeDefense {
    LifeDefenseCard(presentation: .init(defense: defense, plan: plan, tasks: tasks, calendar: calendar), onTalk: onTalk)
}
```

### 6.1 表示の構成（上から）

| 部分 | 内容 | 出す条件 |
|---|---|---|
| 見出し | 盾のアイコン＋「守る時間」。右に状態のチップ | 常に |
| 容量バー | 必要分と可処分分を1本のバーで。下に数字 | `load.critical` があるとき |
| 守る時間の行 | 月のアイコン「睡眠 23:45–7:30」、葉のアイコン「自由時間 20:10–21:10」、余白「19:05–20:10」 | `protectedToday` の各行 |
| 体調の行 | 「今日は作業を控えめに（−20%）」と根拠のチップ | `condition.factor < 1` |
| 後ろに回した作業 | 「負荷の高い『◯◯』は明日以降に」 | `deferredHeavyTaskIds` が空でない |
| 調整の候補 | 候補を最大3行＋「通話で相談」ボタン | `load.level == overload` |

タスク名は `tasks` から、予定名は `plan.timeline` の `event-<id>` から引く。見つからない候補は表示しない。「通話で相談」は既存の `onTalk`（`.scheduleChange`）を呼ぶ。送信・コピー・カレンダー変更のボタンは作らない。

### 6.2 文言（`docs/legal/expression-guardrails.md` に従う）

| 場面 | 文言 |
|---|---|
| チップ `ok` | 入ります |
| チップ `tight` | 余裕が少なめ |
| チップ `overload` | 入り切りません |
| チップ `not_assessed` | 確認中 |
| 容量バーの下 | 12/7 17:00 まで：必要 5時間20分 ／ 使える時間 4時間10分 |
| `overload` の説明 | 睡眠と自由時間を守ると、あと70分入りません。 |
| `tight` の説明 | 予定を足す前に、ここを確認できます。 |
| 体調の行 | 今日は作業を控えめにしています（−20%） |
| 根拠 `sleep_short` | 睡眠が目標より短め |
| 根拠 `hrv_below_usual` | 心拍のゆらぎがふだんより低め |
| 根拠 `resting_hr_above_usual` | 安静時の心拍がふだんより高め |
| 根拠 `self_report_tired` | 本人の申告 |
| 体調の注記 | 計画の量を決めるための目安です。体の状態を判定するものではありません。 |
| 候補の見出し | 調整の候補（アプリからは送信しません） |
| 縮小 | 「レポート」の範囲を40分ぶん減らす相談 |
| 延期 | 「レポート」の締切を1日延ばす相談（12/8 17:00） |
| 辞退 | 12/5 15:00–16:00「定例MTG」を欠席・延期する相談（最大60分あく） |

使わない表現: 「疲れています」「ストレスが高い」「睡眠不足です」「回復します」「休むべき」「◯◯が原因」。欠測のときは体調の行を出さず、欠測を理由にした文も出さない。責める表現（「遅れています」「サボり」）と、辞退を迫る表現（「断りましょう」）も使わない。

## 7. 受入条件

日時は断りがなければ `Asia/Tokyo`、2026-11-02 を計画日とする（既存の `test/fixtures.ts` の `student` に合わせる）。

### 7.1 `packages/felsmata-rhythm/test/condition.test.ts`

HRV の基準 = `[50,52,48,51,49,50,53]`（中央値50）、安静時心拍の基準 = `[58,60,59,61,60,62,60]`（中央値60）。

| # | 入力 | 期待 |
|---|---|---|
| C1 | 全部欠測（睡眠 null、当日値 null、基準 []、申告 null） | factor 1.0、basis []、missing [sleep, hrv, resting_hr]、selfReported false |
| C2 | 睡眠不足 59 / 60 / 119 / 120 / 300 分（他は欠測） | 1.0 / 0.9 / 0.9 / 0.8 / 0.8。60以上は basis [sleep_short] |
| C3 | HRV 当日 43 / 42.5 / 35.5 / 35 | 1.0 / 0.95 / 0.95 / 0.90。減点ありは basis [hrv_below_usual] |
| C4 | 安静時心拍 当日 64 / 65 / 69 / 70 | 1.0 / 0.95 / 0.95 / 0.90。減点ありは basis [resting_hr_above_usual] |
| C5 | HRV 35 と 安静時心拍 70 | 0.90（足さない）。basis に両方 |
| C6 | 申告 2 と HRV 35 | 1.0、selfReported true、basis [] |
| C7 | 申告 4 ／ 申告 5 と睡眠不足 120 ／ さらに HRV 35 | 0.9 [self_report_tired] ／ 0.6 ／ 0.6（下限） |
| C8 | HRV の基準が6日分 | missing に hrv、factor 1.0 |
| C9 | 基準がすべて0 ／ 当日値が NaN ／ 当日値が −1 | missing に入り、減点0 |
| C10 | 申告 0 ／ 6 ／ 3.5 | 申告なしとして扱う（selfReported false） |
| C11 | v1.0 の例: 基準 48 が7日、当日 36（−25%） | 0.95 |

### 7.2 `test/protection.test.ts`（`protectFree`）

空き A = `[09:00–12:00] [13:00–18:00] [19:00–21:00]`（合計600分）、`from` = 当日 00:00。

| # | 入力 | 期待 |
|---|---|---|
| P1 | A、余暇60、余白0.1、係数1.0 | leisure `[20:00–21:00]`、margin `[19:00–20:00]`（54分を切ると残り5分で20分未満のため全部）、work `[09:00–12:00] [13:00–18:00]`、workMinutes 480 |
| P2 | A、余暇60、余白0.1、係数0.8 | usable = floor(540×80×90/10000) = 388、cut 152。work `[09:00–12:00] [13:00–16:25]`（16:28 を5分に切り下げ）、margin `[16:25–18:00] [19:00–20:00]`、workMinutes 385 |
| P3 | 空き `[20:00–20:40]`、余暇60 | leisure `[20:00–20:40]`、work []、workMinutes 0 |
| P4 | 空き `[18:00–19:20]`、余暇60、余白0 | leisure `[18:20–19:20]`、work `[18:00–18:20]`（ちょうど20分は残る）、workMinutes 20 |
| P5 | 空き `[18:00–19:15]`、余暇60、余白0 | leisure `[18:15–19:15]`、margin `[18:00–18:15]`、work [] |
| P6 | 空き `[13:00–18:00]`、`from` 15:02、余暇60、余白0 | 開始可能 15:05。leisure `[17:00–18:00]`、work `[13:00–17:00]`（開始は変えない）、workMinutes 115 |
| P7 | 空き `[13:00–15:10]`、`from` 15:00、余暇60 | 対象10分で20分未満。work は入力のまま、leisure []、workMinutes 0 |
| P8 | 空き `[17:00–17:30] [20:30–21:00]`、余暇60 | leisure は両方の全部、work [] |
| P9 | A、余暇0、余白0、係数1.0 | work は入力と同じ、leisure []、margin [] |

`deferHeavyToday` は関数単体でも確かめる（`run` に配分の代わりの関数を渡す）。

| # | 入力 | 期待 |
|---|---|---|
| H1 | 係数0.85、load 5 のタスクあり | `run` は1回、deferred [] |
| H2 | 係数0.8、load 3 だけ | `run` は1回、deferred [] |
| H3 | 係数0.8、load 4 の a と load 5 の b。`run` はどれを外しても不足を増やさない | deferred [a, b]（締切順）、tasks から両方が外れる |
| H4 | 係数0.8、b を外すと不足が増える `run` | deferred [a]、b は tasks に残る |
| H5 | 係数0.8、`run` が常に undefined | 対象を全部外す |

### 7.3 `test/overload.test.ts`（`assessLoad`）

`now` = 11/2 13:00、`knownThrough` = 11/7 00:00。空きは 11/3〜11/6 の15:00から各日同じ長さ。

| # | 入力 | 期待 |
|---|---|---|
| O1 | タスク r 150分・締切 11/6 17:00。空き 45分×4日 = 180。配分の不足0 | checkpoints 1件（必要150、可処分180、比0.83）、level ok、shortage 0 |
| O2 | 空き 40分×4日 = 160 | 比0.94、level tight |
| O3 | r 160分、空き160（ちょうど一杯） | 比1.0、level tight、shortage 0 |
| O4 | r 170分、空き160、配分の不足10 | 比1.06、level overload、shortage 10、shortTaskIds [r] |
| O5 | a 30分・締切 11/3 15:20、b 60分・締切 11/6 17:00。空き 45分×4日（各日 15:00–15:45） | checkpoints 2件: (30 / 20 / 1.5)、(90 / 180 / 0.5)。critical は a の締切 |
| O6 | 空きなし、r 30分、配分の不足30 | ratio null、level overload |
| O7 | 締切 11/2 12:00（過去） | overdueTaskIds [その id]、checkpoints に入らない |
| O8 | 締切 11/9（確認範囲より先）だけ | unassessedTaskIds、level not_assessed |
| O9 | `allocations` undefined、未来の締切あり | level not_assessed |
| O10 | 締切のあるタスクなし | level ok、checkpoints []、ratio null |
| O11 | r 60分・締切 11/3 17:00。r に確保済みの枠 11/3 10:00–10:30。空き 11/3 15:00–15:40 | 可処分 70（40 + 30） |
| O12 | 比0.84（必要84、可処分100）／ 0.85（85、100） | ok ／ tight |

### 7.4 `test/butching.test.ts`

`whatIf` には実際の `allocateDeadlines` を使う補助関数を渡す。

| # | 入力 | 期待 |
|---|---|---|
| B1 | O4 と同じ（不足10）。`knownThrough` 11/7 00:00 | `[reduce_scope(r, 10, 解消10)]`。延期は 11/7 17:00 が確認範囲を超えるので出ない |
| B2 | B1 に 11/7 15:00–15:40 の空きを足し、`knownThrough` 11/8 00:00 | `[reduce_scope(r,10,10), extend_deadline(r, days 1, newDueAt 2026-11-07T17:00:00+09:00, 解消10)]` |
| B3 | B1 に予定 `mtg`（work、11/3 13:00–14:00）を足す | 末尾に `decline_event(mtg, 解消10)`（min(60, 10)） |
| B4 | B3 の予定の分類を class / personal / lab / unknown、または終日にする | 辞退の候補は出ない |
| B5 | 予定の開始が `now` 以前、または全不足タスクの締切より後 | 辞退の候補は出ない |
| B6 | 不足100、予定60分 | `reduce_scope`（解消100、全部解消）が先、`decline_event`（解消60）が後 |
| B7 | 予定 11/6 16:30–18:00、不足タスクの締切 11/6 17:00 | 空く分は30分（締切で切る） |
| B8 | 不足タスク4件 | `reduce_scope` 4件、延期の試行は締切の早い3件まで、返すのは5件まで |
| B9 | 延期すると他のタスクの不足が増える配置 | その延期は出ない |
| B10 | 不足タスクなし | [] |

### 7.5 `test/life-defense.test.ts`（`buildPlan` 経由）

当日の空きを1つに固定するため、予定を「00:00–15:00」と「16:00–23:59」（どちらも `lab`、`fixed`）にする。`now` = 11/2 13:00。各行で断りがなければ、睡眠記録なし（`sleep: []`）、`futureAvailability = { knownThrough: 11/3 00:00, intervals: [] }` とする。各テストの最初に、`futureWorkday(protection なしの入力).intervals` のうち `now` 以降に終わる区間が `[15:00–16:00]` だけであることを確かめてから本題に入る（睡眠記録なしの入力では、起床の目安が前日 23:00 になり、前日 23:00–23:30 の過ぎた区間が1つ含まれる。これは配分にも保護にも数えられない）。L8 だけは予定なしの別の入力を使う。

| # | 入力 | 期待 |
|---|---|---|
| L1 回帰 | `protection` なし | `lifeDefense` が undefined。既存テストは変更なしで全件通る |
| L2 同値 | `protection {余暇0, 余白0}`、睡眠記録なし | `slots` と `deadlineAllocations` が L1 と deep equal。`lifeDefense.condition` は factor 1.0、missing [sleep, hrv, resting_hr] |
| L3 締切当日・入る | 余暇0・余白0。タスク50分・締切 今日16:00 | todayMinutes 50、不足0、比0.83、level ok |
| L4 締切当日・余暇を守る | L3 を余暇60に | 今日の作業枠なし。`protectedToday` に leisure 15:00–16:00。不足50、level overload、`butching[0]` = reduce_scope 50 |
| L5 体調 | `student` の睡眠（昨夜340分、不足110）＋ signals（HRV 35、基準は7.1）。余暇0・余白0。heavy（id `heavy`、load 5、60分）と light（id `light`、load 2、60分）、どちらも締切 11/6 17:00。`futureAvailability` は 11/3〜11/6 の各日 15:00–16:00、`knownThrough` 11/7 00:00 | factor 0.8、basis [sleep_short, hrv_below_usual]。`protectedToday` に margin 15:45–16:00（今日の作業可能時間は 15:00–15:45）。deferredHeavyTaskIds [heavy]。heavy は todayMinutes 0・不足0（11/3〜11/6 に15分ずつ）。light は todayMinutes 12・不足0。今日の `slots` で作業に選ばれるのは light の 15:00–15:12 だけ。shortageMinutes 0、比 0.42（必要120 ／ 可処分285）、level ok |
| L6 体調・今日しか置けない | L5 の heavy の締切だけを今日 16:00 に変える。light（締切 11/6 17:00）と `futureAvailability`（11/3〜11/6 の各日 15:00–16:00、`knownThrough` 11/7 00:00）は L5 のまま | deferredHeavyTaskIds []（heavy を今日から外すと不足が15→60に増えるため残す）。heavy は todayMinutes 45・不足15。light は todayMinutes 0・不足0（11/3〜11/6 に15分ずつ）。shortageMinutes 15、shortTaskIds [heavy]、level overload。checkpoints は（今日16:00: 必要60 ／ 可処分45 ／ 1.33）、（11/6 17:00: 必要120 ／ 可処分285 ／ 0.42）、critical は今日16:00。butching は `[reduce_scope(heavy, 15, 解消15), extend_deadline(heavy, days 1, newDueAt 2026-11-03T16:00:00+09:00, 解消15)]` |
| L7 体調データ欠損 | L5 から signals と睡眠記録を除く（`sleep: []`） | factor 1.0、basis []、missing [sleep, hrv, resting_hr]。deferredHeavyTaskIds []。`protectedToday` は sleep の1件だけ（leisure・margin なし。今日の作業可能時間は 15:00–16:00 のまま）。`slots` と `deadlineAllocations` は、同じ入力から `protection` を外した計画と deep equal |
| L8 睡眠窓が日付をまたぐ | `profile.fixedWakeMinute = 570`（9:30）、予定なし（`events: []`）、睡眠記録なし、`now` 20:00、余暇60・余白0。タスクは締切なしの1件（60分） | `protectedToday` の sleep は開始 = `plan.latestBedtime`（11/3 01:45）、終了 = `plan.wakeTomorrow`（11/3 09:30）。leisure は 11/2 22:15–22:45 と 11/3 00:15–00:45 の2件（合計60分。間の 22:45–23:30 は夕食、23:45–00:15 は入浴候補）。margin なし。`slots` で選ばれた作業はどれも leisure・sleep と重ならず、22:15 までに終わる |
| L9 本人の確定枠 | 余暇60。15:00–16:00 に本人が動かした作業枠（`adjustments` の move） | その枠は `slots` に残る（余暇より本人の確定を優先） |
| L10 不変条件 | L3〜L7 のすべて | `load.ratio > 1` なら `shortageMinutes > 0`。`shortageMinutes` は `deadlineAllocations` の不足合計と一致 |
| L11 カレンダー未確認 | `futureAvailability` なし、未来の締切あり | level not_assessed、butching [] |

固定データ `fixtures/today-response.json` と `fixtures/planning-v2.json` は変わらない（`git diff --exit-code packages/felsmata-rhythm/fixtures` が0）。

### 7.6 Worker

`apps/felsmata-worker/test/life-defense.test.ts`（単体）。

| # | 入力 | 期待 |
|---|---|---|
| W1 | `LIFE_DEFENSE_ENABLED` 未設定 / `"false"` / `"true"` | false / false / true |
| W2 | 14日分の行（当日 HRV 40、前日まで 50 が13日） | `hrv.today` 40、`hrv.baseline` 13件 |
| W3 | 当日の行なし ／ 値が null | `today` null |
| W4 | 基準の範囲外（14日前）の行 | baseline に入らない |
| W5 | 当日の condition 記録（fatigue 4、sleepiness 2、source call） | selfRating 4 |
| W6 | 前日の記録だけ ／ source が call・user 以外 ／ 値が 3.5 | selfRating null |
| W7 | `load_rating` 5 の行 ／ null の行 ／ 行なし | `load` 5 ／ 付かない ／ 付かない |

`apps/felsmata-worker/test/deadline-forecast.test.ts`（既存の `fixture()` を使う統合テスト。#44 は変更していない）。

| # | 入力 | 期待 |
|---|---|---|
| W8 | フラグなしで `GET /v1/plan/today` | `plan.lifeDefense` がない。応答は現行と同じ |
| W9 | フラグ `"true"` | `plan.lifeDefense.policy` が `{60, 0.1}`。`load.level` が4値のどれか。`felsmata_publish_plan` に送る `p_plan` に `lifeDefense` と測定値が入らない |
| W10 | フラグ `"true"`、カレンダー取得失敗（既存の `fail: "today"`） | `plan.lifeDefense` がない |

### 7.7 iOS `native/ios/FELSMATATests/LifeDefenseTests.swift`

| # | 入力 | 期待 |
|---|---|---|
| I1 | `lifeDefense` のない既存の応答（`today-response.json`） | 復号でき、`plan.lifeDefense == nil` |
| I2 | `lifeDefense` 付きの JSON（テスト内に文字列で持つ。overload、候補3種） | 復号でき、3種の候補が型どおりに読める |
| I3 | 未知の `kind` の候補を含む JSON | その候補だけ読み飛ばし、他は読める |
| I4 | level 4値 | チップが「入ります」「余裕が少なめ」「入り切りません」「確認中」 |
| I5 | 必要320・可処分250・締切 12/7 17:00 | 「12/7 17:00 まで：必要 5時間20分 ／ 使える時間 4時間10分」 |
| I6 | factor 0.8、basis [sleep_short, hrv_below_usual] | 「今日は作業を控えめにしています（−20%）」と根拠2つ |
| I7 | factor 1.0 | 体調の行なし |
| I8 | 候補のタスクが `tasks` にない ／ 予定が `timeline` にない | その候補は表示行に入らない |
| I9 | 表示用の全文言 | 「疲れ」「ストレス」「不足です」「改善」「診断」を含まない |

## 8. 作業一覧

依存順。1単位ごとにコミットする。共通の前提: `git fetch origin && gh pr list --state open` で #44・#45 の状態を確かめる。

| # | 内容 | 変更ファイル | 追加テスト | 完了の確認 |
|---|---|---|---|---|
| 1 | 容量係数 | 新規 `rhythm/src/condition.ts` | `test/condition.test.ts`（C1〜C11） | A |
| 2 | 空きの保護と重い作業の当日回避（関数単体） | 新規 `rhythm/src/protection.ts` | `test/protection.test.ts`（P1〜P9、H1〜H5） | A |
| 3 | 配分器の戻り値に容量を追加、破綻検知 | `rhythm/src/deadlines.ts`（2行）、新規 `src/overload.ts` | `test/overload.test.ts`（O1〜O12） | A |
| 4 | 調整候補 | 新規 `rhythm/src/butching.ts` | `test/butching.test.ts`（B1〜B10） | A |
| 5 | 型の追加、組み立て、`buildPlan` への接続 | `rhythm/src/types.ts`、`src/plan.ts`、`src/index.ts`、新規 `src/defense.ts` | `test/life-defense.test.ts`（L1〜L11） | A ＋ `git diff --exit-code fixtures` |
| 6 | Worker の入力づくりとフラグ | 新規 `worker/src/life-defense.ts`、`env.ts`、`wrangler.toml` | `test/life-defense.test.ts`（W1〜W7） | B |
| 7 | Worker の接続 | `worker/src/planning.ts`、`deadline-forecast.ts` | `test/deadline-forecast.test.ts` に W8〜W10 | B |
| 8 | iOS の復号と文言 | 新規 `ios/Plan/LifeDefense.swift`、`Today/TodayResponse.swift`、`Today/TodayPlan.swift` | `FELSMATATests/LifeDefenseTests.swift`（I1〜I9） | C |
| 9 | iOS のカード | 新規 `ios/Plan/LifeDefenseCard.swift`（`#Preview` で ok / tight / overload の3状態）、`Plan/PlanView.swift`（1行） | 追加なし（8のテストが文言を網羅） | C の全件 |
| 10 | 全体の確認と PR | なし | なし | A・B・C の全件、`slopguard check --worktree`、`gh pr create --base main`（マージしない） |

確認コマンド。

**A（rhythm）**

```bash
cd packages/felsmata-rhythm
npm install
npm test
npm run typecheck
```

**B（Worker）**

```bash
cd apps/felsmata-worker
npm install
npm test
npm run typecheck
```

**C（iOS）**

```bash
cd native/ios
test -f Config/Secrets.xcconfig || cp Config/Secrets.xcconfig.example Config/Secrets.xcconfig
xcodegen generate
mkdir -p FELSMATA.xcodeproj/project.xcworkspace/xcshareddata/swiftpm
cp Config/Package.resolved FELSMATA.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
xcrun simctl list devices available | grep iPhone      # 使える Simulator を1つ選び、括弧内の id（UDID）を控える
SIM_ID=<上で選んだ Simulator の id>
xcodebuild test -project FELSMATA.xcodeproj -scheme FELSMATA \
  -destination "platform=iOS Simulator,id=$SIM_ID" \
  -disableAutomaticPackageResolution CODE_SIGNING_ALLOWED=NO \
  -only-testing:FELSMATATests/LifeDefenseTests
```

単位9と10では `-only-testing` を外して `FELSMATATests` 全件を流す。既存の `Secrets.xcconfig` は上書きしない。`xcodegen generate` のたびに `Package.resolved` をコピーし直す。

守ること。

- `main` へ直接 push しない。PR をマージしない。Worker をデプロイしない。`wrangler.toml` の `LIFE_DEFENSE_ENABLED` は `"false"` のままにする。
- lint・型・テストを抑制しない。既存テストの期待値を書き換えない。既存テストが落ちたら、新しいコードの側を直す。
- 7章の期待値と実際の計算が食い違ったら、テストを合わせず止めて報告する（当日の空きが `[15:00–16:00]` にならない場合を含む）。
- rebase で `plan.ts`・`planning.ts`・`PlanView.swift` が大きく衝突したら、推測で解かずに止める。

## 9. v1.0 と現行の矛盾と判断

### 9.1 今回の判断（既存の動作を壊さない側）

| # | 矛盾 | 判断 | 理由 |
|---|---|---|---|
| 1 | v1.0 はアプリ名を FELSTUNING、現行リポジトリは FELSMATA（`com.felsmata.app`） | FELSMATA のまま | `AGENTS.md` が本人決定なしの変更を禁じている |
| 2 | v1.0 は OR-Tools CP-SAT と重み付き目的関数、現行は TypeScript の締切順配分 | 既存の配分器に保護後の空きを渡す合成にする。目的関数は入れない | 新しいサーバー基盤は対象外。重みの根拠がなく、検証できない重みはテストで証明できない。依存関係・場所・切替を扱う段階で置き換えを再検討する |
| 3 | v1.0 §11 は睡眠6時間以上を最低ラインの例、現行は7時間未満にしない（`MIN_SLEEP_NEED_MINUTES = 420`） | 現行のまま | 厳しい側が睡眠を守る。変えると既存の計画がすべて変わる |
| 4 | v1.0 の PL-21・YR-07 はカレンダー反映と送信を P0、MVP v1.4 は読み取り専用で送信は後続 | 提示だけ実装。送信用のフラグも作らない | 外部送信は今回禁止。使わないフラグは空の拡張点になる |
| 5 | v1.0 の BT 群は P1、YR-07 は P0 | 検知（BT-01）と予兆・候補の提示まで | 計算が共通で、提示は外部に影響しない |
| 6 | #44 が「今日を軽くする」仕組み（`lighterWorkReason`、`workCheckIn`、`lighterToday`）を持つ | 今回は main を基準に容量係数で実装する。#44 マージ時に一本化する | 両方が効くと二重に減る。一本化の案: `lighterToday` を削り、`workCheckIn` を `signals.selfRating` に渡す |
| 7 | 既存の通話指示は「疲れ・眠気を数値で尋ねない」「HRV から不調を推定しない」 | 新しく尋ねない。本人が数値で答えた記録があるときだけ使う。係数は計画の量の目安とし、体の状態は表示しない | 既存の方針と表現ガードレールを守る |
| 8 | v1.0 の YR-01 は端末内原則、計画はサーバーで計算 | 新しいデータをサーバーに保存しない。`lifeDefense` は DB に入れず、測定値を出力に含めない | 日次集約は既存の同意の範囲。外部 AI にも渡さない |
| 9 | v1.0 §8 は `task_blocks` / `plans` / `capacity_alerts` などのテーブル | 作らない | 毎回全体を再計算する現行方式で足りる。保存すると同期と削除の仕様が要る |
| 10 | `model.ts` の Planning v2 型（`PlanTask`、`PlanningCapacity` など）が未使用のまま存在 | 使わず、稼働中の `TaskItem` を拡張 | 3つ目のタスク型を増やさない。`model.ts` の扱いは別途決める |
| 11 | `git-flow.md` は同じレーンの平行 PR を禁止。#44・#45 が `native/ios` を変更中 | 本人の指示で進める。iOS の既存ファイルは3つ・計4行に抑える | 新規ファイル中心にし、共有ファイル（`project.yml` ほか）と Home は触らない |
| 12 | `AGENTS.md` は Swift のモジュール名を FELSTUNING と書くが、テストは `@testable import FELSMATA` | コードに合わせて `FELSMATA` | 実際のコードが正。`AGENTS.md` は今回触らない |
| 13 | 生活防衛を既定で有効にすると、本番の計画が変わる（夜の作業提案が減り、不足の表示が増える） | フラグ `LIFE_DEFENSE_ENABLED` を既定 false にして入れる | 余暇60分などの初期値は本人の決定事項。デプロイと有効化は本人の指示で行う |

### 9.2 本人が後で決めること

1. **余暇の下限**: 初期値は1日60分。妥当か。平日と休日で変えるか。本人が設定画面で変えられるようにするか。
2. **余暇と締切の優先**: 余暇を守ると当日の締切に入らないとき（7.5 の L4）、いまは破綻として候補を出す。「今日は自由時間を使う」を本人が選べるようにするか。
3. **余白の割合と予兆の境界**: 初期値は10%と0.85。
4. **容量係数の段階**: 睡眠 −10/−20、HRV・安静時心拍 −5/−10、申告 −10/−20、下限0.6、重い作業を避ける境界0.8。N=1 の実績で見直す。
5. **辞退の候補にする予定の種類**: いまは `work` だけ。研究室・不明・通話で登録した予定を含めるか。
6. **候補の並び順**: いまは縮小 → 延期 → 辞退。
7. **有効化の時期**: `LIFE_DEFENSE_ENABLED` を `"true"` にして Worker をデプロイする時期。#44 のマージ前か後か。
8. **分割可否・締切変更可否（TM-10、TM-11）の保存先**: #44 の `felsmata_save_user_task` に項目を足すか、別テーブルにするか。決まれば「延期の候補は締切を動かせるタスクだけ」に絞れる。
9. **3日目以降の予定の辞退候補**: 出すには、Worker が翌日以降の予定の ID と時刻をエンジンに渡す変更が要る。
10. **医療相談の勧奨（YR-11）**: どの材料が何日続いたら出すか、文言をどうするか。法務の確認が要る。
11. **#44 との統合順**: #44 を先にマージするなら、本 PR は rebase で `plan.ts`・`planning.ts`・`PlanView.swift` を解消する。本 PR を先にするなら #44 側で同じ解消が要る。