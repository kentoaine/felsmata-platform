import { DEFAULT_PLACEMENT_HABIT, DEFAULT_PROFILE } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables } from "../src/call-context";
import { stepLoad } from "../src/task-actions";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { futureAvailabilityFor } from "../src/future-days";
import type { ProfileRow, TaskWithSteps } from "../src/models";

const timeZone = "Asia/Tokyo";
const now = "2026-12-11T09:00:00+09:00";
const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 420, morning_call_minutes: null, evening_call_minutes: null,
  metric_sources: {}, onboarded_at: null,
};

function task(id: string, dueAt: string | null, minutes: readonly number[], load: TaskWithSteps["load"] = "normal"): TaskWithSteps {
  return {
    id, category_id: null, title: id, goal: "", due_at: dueAt, load, status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false, fm_task_phases: [],
    fm_task_steps: minutes.map((value, position) => ({
      id: `${id}-s${String(position)}`, task_id: id, title: `${id}の一歩${String(position + 1)}`, minutes: value, position, done_at: null,
    })),
  };
}
function first<T>(items: readonly T[] | undefined): T {
  const [item] = items ?? [];
  if (item === undefined) throw new Error("空の配列");
  return item;
}
const steps = (count: number) => Array.from({ length: count }, () => 25);
const base: DayPlanInput = { now, timeZone, profile, level: "steady", score: 60, events: [], sleep: [], tasks: [] };
const future = (through: string, busy: NonNullable<DayPlanInput["future"]>["busy"] = []) => ({ through, busy });
const focusOf = (plan: Awaited<ReturnType<typeof buildDayPlan>>) => plan.blocks.filter((block) => block.kind === "focus");
const breaksOf = (plan: Awaited<ReturnType<typeof buildDayPlan>>) => plan.blocks.filter((block) => block.kind === "break");
const taskMinutes = (plan: Awaited<ReturnType<typeof buildDayPlan>>, id: string) =>
  focusOf(plan).filter((block) => block.taskId === id).reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);

describe("通話用の締切の見通し", () => {
  const due = "2026-12-13T18:00:00+09:00";
  const day = { ...base, future: future("2026-12-15") };
  const risk = async (count: number, dueAt = due, options: Partial<DayPlanInput> = {}) =>
    first((await buildDayPlan({ ...day, ...options, tasks: [task("資料", dueAt, steps(count))] })).deadlineRisks);

  it.each([[10, "on_track"], [11, "tight"], [30, "tight"], [31, "behind"]] as const)(
    "10枠ずつ3日。残り%i個なら空く日が2日、1日以下、または枠不足で %s", async (count, level) => {
      expect((await risk(count)).level).toBe(level);
    });

  it("8・1・1枠の日で7割ちょうどは余白あり、7割を超えたら少ない", async () => {
    const busy = ["12", "13"].flatMap(d => {
      const at = (clock: string) => `2026-12-${d}T${clock}:00+09:00`;
      return [{ start: at("00:00"), end: at("09:00") }, { start: at("09:25"), end: at("23:59") }]
        .map(span => ({ ...span, noTaskOnly: true, title: "" }));
    });
    const options = { habit: { ...DEFAULT_PLACEMENT_HABIT, maxFocusBlocks: 8 }, future: future("2026-12-13", busy) };
    expect((await risk(7, due, options)).level).toBe("on_track");
    expect((await risk(8, due, options)).level).toBe("tight");
  });

  it("今日の残り25分は使え、24分は使えない。先の締切が取った枠を重ねて使わない", async () => {
    const at = (m: number) => `2026-12-11T09:${String(m)}:00+09:00`;
    expect((await risk(1, at(24))).level).toBe("behind");
    expect((await risk(1, at(25))).level).toBe("tight");
    const tasks = [task("後", at(30), [5]), task("先", at(25), [5])];
    const plan = await buildDayPlan({ ...day, tasks });
    expect(plan.deadlineRisks).toEqual([{ taskId: "後", level: "behind", shortageMinutes: 25 }, { taskId: "先", level: "tight" }]);
  });

  it("合意した開始より前の空きを足さず、合意した最初の1個と休憩を二重に使わない", async () => {
    const held = { ...task("原稿", "2026-12-11T15:50:00+09:00", [1, 1]), planned_at: "2026-12-11T15:00:00+09:00" };
    const before = await buildDayPlan({ ...day, tasks: [held] });
    expect(before.deadlineRisks).toEqual([{ taskId: held.id, level: "behind", shortageMinutes: 25 }]);
    const just = await buildDayPlan({ ...day, tasks: [{ ...held, due_at: "2026-12-11T15:55:00+09:00" }] });
    expect(just.deadlineRisks).toEqual([{ taskId: held.id, level: "tight" }]);
  });

  it("現地23:59は前日の就寝まで。締切当日の枠や当日になってからの約束で不足を埋めない", async () => {
    expect((await risk(11, "2026-12-12T14:59:00Z")).level).toBe("behind");
    expect((await risk(11, "2026-12-12T14:58:00Z")).level).toBe("tight");
    expect((await risk(21, "2026-12-13T14:59:00Z")).level).toBe("behind");
    const late = { ...task("資料", "2026-12-13T14:59:00Z", [25]), planned_at: "2026-12-13T09:00:00+09:00" };
    const plan = await buildDayPlan({ ...day, tasks: [late] });
    expect(plan.deadlineRisks).toEqual([{ taskId: late.id, level: "behind", shortageMinutes: 25, projection: { todayActions: 0, remainingOnEve: 1 } }]);
    expect(plan.spread?.[0]?.days).toEqual([{ date: "2026-12-13", actionCount: 1, minutes: 25 }]);
  });

  it("未分解、空の木、分解失敗、題名と同じ一歩、締切なし、予定の見通し不足は不明。完了は除く", async () => {
    const same = task("資料", due, [1]);
    const tasks = [task("仮", due, []), { ...task("空", due, [1]), fm_task_nodes: [] },
      { ...task("分解失敗", due, [1, 2]), decompose_failed: true },
      { ...same, fm_task_steps: same.fm_task_steps.map(s => ({ ...s, title: "　資料 " })) },
      task("未定", null, [1]), task("範囲外", "2026-12-16T23:59:00+09:00", steps(80))];
    const plan = await buildDayPlan({ ...day, tasks: [...tasks, { ...same, id: "完了", completed_at: now }] });
    expect(plan.deadlineRisks).toEqual(tasks.map(t => ({ taskId: t.id, level: "unknown" })));
    expect(plan.spread?.find(s => s.taskId === "範囲外")?.horizonComplete).toBe(false);
  });

  async function variables(tasks: TaskWithSteps[], kind: "morning" | "evening" = "morning") {
    const plan = await buildDayPlan({ ...day, level: "low", tasks, habit: { ...DEFAULT_PLACEMENT_HABIT, maxFocusBlocks: 2 } });
    return buildCallVariables({ plan, tasks, deadlineRisks: plan.deadlineRisks, tomorrowStart: plan.tomorrowStart, now, profile, timeZone, kind, style: "reduce",
      memories: [], localMemories: [], taskWeights: [], categories: [], recentSummaries: [] });
  }

  it("8個を4日に配り、今日を見送って翌日から案どおりなら前日に4個。体調や余裕は含めない", async () => {
    const result = await variables([task("発表資料", "2026-12-15T23:59:00+09:00", steps(8))]);
    expect(result.deadline_risk).toBe("発表資料: 締切 12/15、残り8個。今日の2個を見送り、明日から案どおり進めると、締切前日に4個残る見込み。");
    expect(result.deadline_risk).not.toMatch(/余裕|体調|点数|睡眠|心拍|low|分/u);
    const unknown = await variables([task("調査", "2026-12-16T15:00:00+09:00", steps(80)), task("原稿", due, [])]);
    expect(unknown.deadline_risk).toBe("締切が迫っているものはない");
    expect(unknown.open_tasks).toContain("原稿（締切 12/13、量は未確認");
    const privateTitle = await variables([task("体調の記録", due, steps(8)), task("余裕の点数", due, steps(8))]);
    expect(privateTitle.deadline_risk).toContain("タスク: 締切 12/13");
    expect(privateTitle.deadline_risk).not.toMatch(/体調|余裕|点数/u);
  });

  it("今日の枠がない場合は見送りと決めつけず、既存の約束も変えない", async () => {
    const result = await variables([{ ...task("確認", due, [25]), planned_at: "2026-12-13T09:00:00+09:00" }], "evening");
    expect(result.deadline_risk).toContain("今の配分では、締切前日に1個残る見込み");
    expect(result.open_tasks).toContain("12/13 09:00 から");
    expect(result.proposed_plan).toContain("開始時刻は合意済み");
    expect(result.opening_line).toBe("今日の案に置ける作業はないで。「確認」は決めてた12月13日の9時からでええ？");
    expect(result.call_goal).toContain("合意済みの開始時刻と個数");
    expect(result.call_goal).not.toContain("次の開始候補");
  });

  it("reduce は先頭の別の作業で埋めず、締切の迫る作業を一歩残す", async () => {
    const other = { ...task("整理", null, [25]), planned_at: now };
    const result = await variables([other, task("提出", "2026-12-11T11:00:00+09:00", [25])]);
    expect(result.proposed_plan).toContain("今日は1個の案。次は09:35 提出「提出の一歩1」");
    expect(result.opening_line).toContain("「提出」");
    expect(result.proposed_plan).not.toContain("整理");
    expect(result.open_tasks).toContain("整理（12/11 09:00 から");
  });

  it("締切順に最大3件。提案は behind、tight の順で時刻未定の一歩も相談に残す", async () => {
    const tasks = [59, 58, 57, 56].map(m => task(`資料${String(m)}`, `2026-12-11T09:${String(m)}:00+09:00`, [1]));
    const result = await variables(tasks);
    expect(result.deadline_risk.split(" / ")).toEqual([56, 57, 58].map(m => `資料${String(m)}: 締切までの余白が少ない`));
    expect(result.proposed_plan.match(/資料\d+の一歩1/gu)).toEqual(["資料57の一歩1", "資料58の一歩1", "資料59の一歩1", "資料56の一歩1"]);
  });
});

describe("締切までの配分(future)", () => {
  it("future も easeToday も無いとき、応答に spread は付かず、今日の置き方は変わらない", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", steps(7)), task("b", null, steps(3))];
    const plan = await buildDayPlan({ ...base, tasks });
    expect(plan).not.toHaveProperty("spread");
    expect(taskMinutes(plan, "a")).toBe(50);
    expect(taskMinutes(plan, "b")).toBe(50);
    expect(await buildDayPlan({ ...base, tasks, easeToday: false })).toEqual(plan);
  });

  it("旧見積もりが計180分でも8個として7日後までに配る", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", [25, 25, 25, 25, 25, 25, 15, 15])];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]).toMatchObject({ taskId: "a", remainingActions: 8, todayActions: 1, unplacedActions: 0, remainingMinutes: 200, unplacedMinutes: 0, horizonComplete: true });
  });

  it("残り8個で締切が10日先のとき、今日1歩を置く", async () => {
    const tasks = [task("a", "2026-12-21T18:00:00+09:00", steps(8))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]?.days[0]).toEqual({ date: "2026-12-11", actionCount: 1, minutes: 25 });
  });

  it("締切を過ぎたタスクは、future があっても今日のブロックに残り、今と同じ50分まで置く", async () => {
    const tasks = [task("late", "2026-12-10T18:00:00+09:00", steps(6))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "late")).toBe(50);
    expect(taskMinutes(await buildDayPlan({ ...base, tasks }), "late")).toBe(50);
  });

  it("配分の行が無い(締切なし)タスクは50分のまま", async () => {
    const plan = await buildDayPlan({ ...base, tasks: [task("free", null, steps(6))], future: future("2026-12-25") });
    expect(taskMinutes(plan, "free")).toBe(50);
    expect(plan.spread).toEqual([]);
  });

  it("複数のタスクでも、配分の境目で空きが刻まれず、朝食のあとの空きに 25分が続けて置ける", async () => {
    const tasks = ["a", "b", "c"].map((id, index) => task(id, `2026-12-${String(19 + index)}T18:00:00+09:00`, steps(8)));
    const plan = await buildDayPlan({
      ...base, now: "2026-12-11T08:20:00+09:00", tasks, future: future("2026-12-25"),
      events: [{ start: "2026-12-11T12:00:00+09:00", end: "2026-12-11T14:00:00+09:00", title: "" }],
    });
    const morning = focusOf(plan).filter((block) => block.end <= Date.parse("2026-12-11T12:00:00+09:00"));
    expect(morning.map((block) => block.taskId)).toEqual(["a", "b", "c"]);
    expect(morning[0]?.start).toBe(Date.parse("2026-12-11T08:35:00+09:00"));
    for (const block of morning) expect(block.end - block.start).toBe(25 * 60_000);
  });

  it("spread は個数を保存し、旧形式の分数も個数×25で一致する", async () => {
    const tasks = [task("a", "2026-12-16T18:00:00+09:00", [20, 25, 15, 25, 20, 25, 15, 25]), task("b", "2026-12-14T18:00:00+09:00", steps(5))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(plan.spread).toHaveLength(2);
    for (const item of plan.spread ?? []) {
      const source = first(tasks.filter(candidate => candidate.id === item.taskId));
      expect(item.remainingActions).toBe(source.fm_task_steps.length);
      expect(item.remainingMinutes).toBe(item.remainingActions * 25);
      expect(item.unplacedMinutes).toBe(item.unplacedActions * 25);
      let cumulative = 0;
      for (const day of item.days) {
        cumulative += day.actionCount;
        expect(day.minutes).toBe(day.actionCount * 25);
        expect(Number.isInteger(day.actionCount)).toBe(true);
      }
      expect(cumulative + item.unplacedActions).toBe(item.remainingActions);
      expect(item.unplacedMinutes).toBe(0);
    }
  });

  it.each([
    { easeToday: true }, { habit: { ...DEFAULT_PLACEMENT_HABIT, maxFocusBlocks: 4 } },
  ])("今日の上限を配分にも効かせ、あふれた分は翌日以降か unplaced に出る %j", async (limit) => {
    const tasks = [task("a", "2026-12-12T18:00:00+09:00", steps(16))];
    const plan = await buildDayPlan({ ...base, tasks, ...limit, future: future("2026-12-25") });
    const item = first(plan.spread);
    expect(plan.pacing.maxFocusBlocks).toBe(4);
    expect(item.days[0]).toEqual({ date: "2026-12-11", actionCount: 4, minutes: 100 });
    expect(taskMinutes(plan, "a")).toBe(100);
    const later = item.days.filter((day) => day.date > "2026-12-11").reduce((sum, day) => sum + day.minutes, 0);
    expect(100 + later + item.unplacedMinutes).toBe(400);
  });

  it("学んだ上限で今日の配分が尽きても、合意済みの一歩を明日以降に重ねて数えない", async () => {
    const tasks = [
      task("urgent", "2026-12-12T17:00:00+09:00", steps(16)),
      { ...task("agreed", "2026-12-14T18:00:00+09:00", [25]), planned_at: "2026-12-11T13:00:00+09:00" },
    ];
    const habit = { ...DEFAULT_PLACEMENT_HABIT, maxFocusBlocks: 4 };
    const plan = await buildDayPlan({ ...base, tasks, habit, future: future("2026-12-25") });
    expect(focusOf(plan)).toHaveLength(4);
    expect(plan.spread?.find((item) => item.taskId === "agreed")).toMatchObject({
      days: [{ date: plan.date, minutes: 25 }], remainingMinutes: 25, unplacedMinutes: 0,
    });
  });

  it("明日の約束を先に確保し、1個を今日にも明日にも置かない", async () => {
    const planned_at = "2026-12-12T15:30:00+09:00";
    const held = { ...task("a", "2026-12-13T18:00:00+09:00", [5]), planned_at };
    const plan = await buildDayPlan({ ...base, tasks: [held], future: future("2026-12-13") });
    expect(plan.actionCount).toBe(0);
    expect(plan.nextAction).toBeNull();
    expect(plan.slotContext.days[1]?.focus).toEqual([{ start: planned_at, end: "2026-12-12T15:55:00+09:00" }]);
    expect(plan.spread).toEqual([{
      taskId: "a", dueAt: held.due_at, todayActions: 0, remainingActions: 1, remainingMinutes: 25,
      days: [{ date: "2026-12-12", actionCount: 1, minutes: 25 }], unplacedActions: 0, unplacedMinutes: 0, horizonComplete: true,
    }]);
  });

  it("予定を先読みしない場合も、確認した範囲より後の約束も、今日やそれ以前の日へ前倒ししない", async () => {
    const held = { ...task("a", "2026-12-15T18:00:00+09:00", [25, 25]), planned_at: "2026-12-14T11:00:00+09:00" };
    const input = { ...base, tasks: [held] };
    const today = await buildDayPlan(input);
    expect(today).toMatchObject({ actionCount: 0, nextAction: null });
    expect(today.spread).toBeUndefined();
    const partial = await buildDayPlan({ ...input, future: future("2026-12-13") });
    expect(partial).toMatchObject({ actionCount: 0, nextAction: null });
    expect(partial.spread).toMatchObject([{ days: [], unplacedActions: 2, horizonComplete: false }]);
  });

  it("5分単位に丸めず25分あれば仮置きし、24分では締切に間に合わない", async () => {
    const day = { ...base, now: "2026-12-11T09:02:00+09:00", future: future("2026-12-11") };
    const one = (time: string) => buildDayPlan({ ...day, tasks: [task("a", `2026-12-11T${time}:00+09:00`, [5])] });
    const exact = await one("09:27");
    expect(exact.nextAction).toMatchObject({ nodeId: "a-s0", start: Date.parse(day.now) });
    expect(exact.spread?.[0]).toMatchObject({ todayActions: 1, unplacedActions: 0 });
    const short = await one("09:26");
    expect(short.nextAction).toBeNull();
    expect(short.spread?.[0]).toMatchObject({ todayActions: 0, unplacedActions: 1, unplacedMinutes: 25 });
  });

  it.each(["09:28:00.123", "09:28:00.122"])("予定間に25分そろう場合だけ今日と翌日に配置する %s", async end => {
    const busy = (date: string) => [
      { start: date + "T07:00:00+09:00", end: date + "T09:03:00.123+09:00", title: "", noTaskOnly: true },
      { start: date + "T" + end + "+09:00", end: date + "T23:59:00+09:00", title: "", noTaskOnly: true },
    ];
    const plan = await buildDayPlan({ ...base, events: busy("2026-12-11"), future: future("2026-12-12", busy("2026-12-12")),
      tasks: [task("a", "2026-12-12T10:00:00+09:00", [15, 5])] });
    const fits = end.endsWith("123");
    expect(plan.nextAction?.start).toBe(fits ? Date.parse("2026-12-11T09:03:00.123+09:00") : undefined);
    expect(plan.spread?.[0]?.days.map(day => day.actionCount)).toEqual(fits ? [1, 1] : []);
    expect(plan.spread?.[0]?.unplacedActions).toBe(fits ? 0 : 2);
  });

  it("今日のいちばん近い約束を強調し、未合意の枠は残す", async () => {
    const agreed = { ...task("a", null, [20, 10]), planned_at: "2026-12-11T09:30:00+09:00" };
    const day = { ...base, tasks: [agreed, task("b", "2026-12-11T10:30:00+09:00", [15])] };
    const plan = await buildDayPlan(day);
    expect(plan.blocks[0]).toMatchObject({ taskId: "b", start: Date.parse(day.now) });
    expect(plan.nextAction).toEqual({ taskId: "a", nodeId: "a-s0", title: "aの一歩1", start: Date.parse(agreed.planned_at) });
    expect(plan.actionCount).toBe(3);
    expect(await buildDayPlan(day)).toEqual(plan);
  });

  it("先の日は昼以降の窓も残し、日ごとの配分を10個に制限する", async () => {
    const available = futureAvailabilityFor({
      date: "2026-12-11", timeZone, profile: profileFor(), reserveMorningPrep: false, through: "2026-12-13", busy: [],
    });
    expect(available.knownThrough).toBe("2026-12-14T00:00:00+09:00");
    const minutesOn = (date: string) => available.intervals.filter((interval) => interval.start.startsWith(date))
      .reduce((sum, interval) => sum + (Date.parse(interval.end) - Date.parse(interval.start)) / 60_000, 0);
    expect(new Set(available.intervals.map((interval) => interval.start.slice(0, 10)))).toEqual(new Set(["2026-12-12", "2026-12-13"]));
    for (const date of ["2026-12-12", "2026-12-13"]) expect(minutesOn(date)).toBeGreaterThan(250);
    const plan = await buildDayPlan({ ...base, tasks: [task("a", "2026-12-13T23:00:00+09:00", steps(40))], future: future("2026-12-13") });
    expect(plan.spread?.[0]?.days.map(day => day.actionCount)).toEqual([10, 10, 10]);
    expect(plan.spread?.[0]?.unplacedActions).toBe(10);
  });

  it("through は今日から14日までに切る", () => {
    const available = futureAvailabilityFor({
      date: "2026-12-11", timeZone, profile: profileFor(), reserveMorningPrep: false, through: "2027-03-01", busy: [],
    });
    expect(available.knownThrough).toBe("2026-12-26T00:00:00+09:00");
  });

  it("先の日の配分でも、土曜に重い作業だけを避け、軽い作業を置く", async () => {
    const due = "2026-12-14T18:00:00+09:00";
    const plan = await buildDayPlan({ ...base, future: future("2026-12-14"),
      timePreferences: [{ context: { startMinute: 0, endMinute: 1440, weekdays: [7], stance: "avoid", load: "heavy" }, created_at: now }],
      tasks: [task("h", due, steps(8), "heavy"), task("l", due, steps(8), "light")] });
    const saturday = (id: string) => plan.spread?.find(item => item.taskId === id)?.days.find(day => day.date === "2026-12-12");
    expect(saturday("h")).toBeUndefined();
    expect(saturday("l")?.minutes).toBeGreaterThan(0);
  });

  it("翌日も合意した一歩を先に確保し、残りを置かない帯の外の向く時刻に寄せる", async () => {
    const agreed = { ...task("a", null, [25]), planned_at: "2026-12-12T09:00:00+09:00" };
    const day = { ...base, future: future("2026-12-13"), tasks: [agreed, task("b", null, [25])] };
    const avoid = { created_at: now, context: { startMinute: 0, endMinute: 600, weekdays: [7], stance: "avoid" as const, load: "any" as const } };
    const suits = { created_at: now, context: { ...avoid.context, startMinute: 990, endMinute: 1050, stance: "suits" as const } };
    expect((await buildDayPlan({ ...day, timePreferences: [avoid] })).tomorrowStart).toBe("2026-12-12T10:00:00+09:00");
    expect((await buildDayPlan({ ...day, timePreferences: [avoid, suits] })).tomorrowStart).toBe("2026-12-12T16:30:00+09:00");
    const early = await buildDayPlan({
      ...day, future: future("2026-12-13", [{ start: "2026-12-12T04:00:00+09:00", end: "2026-12-12T06:30:00+09:00", title: "" }]),
      timePreferences: [{ ...avoid, context: { ...avoid.context, startMinute: 390, endMinute: 480 } }],
    });
    expect(early.tomorrowStart).toBe("2026-12-12T08:00:00+09:00");
    expect(early.slotContext.days[1]?.free[0]?.start).toBe(early.tomorrowStart);
  });

  it("noTaskOnly の先の日の区間は置かない帯にするだけで、起床を前倒しにしない", () => {
    const common = { date: "2026-12-11", timeZone, profile: profileFor(), reserveMorningPrep: true, through: "2026-12-12" };
    const block = { start: "2026-12-12T05:30:00+09:00", end: "2026-12-12T06:30:00+09:00", title: "" };
    const quiet = futureAvailabilityFor({ ...common, busy: [] });
    const living = futureAvailabilityFor({ ...common, busy: [{ ...block, noTaskOnly: true }] });
    const fixed = futureAvailabilityFor({ ...common, busy: [block] });
    expect(first(living.intervals).start).toBe(first(quiet.intervals).start);
    expect(first(fixed.intervals).start).not.toBe(first(quiet.intervals).start);
  });

  it("歩の重さは属する工程の重さを使い、工程が無ければタスクの重さ", () => {
    const heavy = { ...task("a", null, [25, 25]), load: "light" as const };
    const phased: TaskWithSteps = {
      ...heavy, fm_task_phases: [{
        id: "00000000-0000-4000-8000-0000000000aa", task_id: "a", phase_key: "outline", title: "構成", todo: "", minutes: 25, base_minutes: 25,
        load: "heavy", position: 0, skipped: false,
      }],
    };
    expect(stepLoad(phased, { phase_id: "00000000-0000-4000-8000-0000000000aa" })).toBe("heavy");
    expect(stepLoad(phased, { phase_id: null })).toBe("light");
    expect(stepLoad(phased, {})).toBe("light");
  });
});

describe("抑える日(easeToday)", () => {
  const many = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => task(id, null, [25]));
  const day: DayPlanInput = { ...base, now: "2026-12-11T09:00:00+09:00", tasks: many };
  const EASED_SENTENCE = "集中を4回までにし、休憩を長めに取る案にしてある。理由は説明しない。";
  const callVariables = (plan: Awaited<ReturnType<typeof buildDayPlan>>) => buildCallVariables({
    kind: "morning", now: day.now, timeZone, profile, plan, tasks: many, categories: [], recentSummaries: [],
    memories: [], localMemories: [], taskWeights: [],
  });

  it("段階が good でも、集中を4回までにする", async () => {
    const usual = await buildDayPlan({ ...day, level: "good", score: 90 });
    const eased = await buildDayPlan({ ...day, level: "good", score: 90, easeToday: true });
    expect(focusOf(usual).length).toBeGreaterThan(4);
    expect(focusOf(eased)).toHaveLength(4);
    expect(eased.pacing).toEqual({ eased: true, maxFocusBlocks: 4, breakMinutes: 10, longBreakMinutes: 20, longBreakEvery: 2 });
  });

  it("今日の点数が無い日にも効く", async () => {
    const plan = await buildDayPlan({ ...day, level: null, score: null, easeToday: true });
    expect(plan.hasConditionToday).toBe(false);
    expect(focusOf(plan)).toHaveLength(4);
  });

  it("休憩は10分、2回ごとに20分になる(休憩枠は今の break のまま)", async () => {
    const plan = await buildDayPlan({ ...day, easeToday: true });
    const rest = (plan.blocks.filter((block) => block.kind === "break")).map((block) => (block.end - block.start) / 60_000);
    expect(rest.slice(0, 2)).toEqual([10, 20]);
    expect(new Set(plan.blocks.map((block) => block.kind))).toEqual(new Set(["focus", "break"]));
    expect(breaksOf(await buildDayPlan({ ...day })).map((block) => (block.end - block.start) / 60_000).slice(0, 2)).toEqual([5, 5]);
  });

  it("easeToday が無い、または false のときは今と同じで、pacing は常に返す", async () => {
    const plain = await buildDayPlan({ ...day, level: "good", score: 90 });
    expect(await buildDayPlan({ ...day, level: "good", score: 90, easeToday: false })).toEqual(plain);
    expect(plain.pacing).toEqual({ eased: false, maxFocusBlocks: 12, breakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 });
  });

  it("重い作業の順も reasonKey も、easeToday だけでは変わらない", async () => {
    const heavy = [task("h", null, [25], "heavy"), task("n", null, [25]), task("l", null, [25], "light")];
    for (const condition of [{ level: "steady", score: 60 }, { level: null, score: null }] as const) {
      const usual = await buildDayPlan({ ...day, ...condition, tasks: heavy });
      const eased = await buildDayPlan({ ...day, ...condition, tasks: heavy, easeToday: true });
      expect(eased.reasonKey).toBeUndefined();
      expect(focusOf(eased).map((block) => block.taskId)).toEqual(focusOf(usual).map((block) => block.taskId));
    }
  });

  it("通話の変数に1文が入り、理由に当たる語は入らない。点数の無い日にも付く", async () => {
    const withCondition = callVariables(await buildDayPlan({ ...day, level: "steady", score: 60, easeToday: true })).condition_note;
    const without = callVariables(await buildDayPlan({ ...day, level: null, score: null, easeToday: true })).condition_note;
    for (const note of [withCondition, without]) {
      expect(note).toContain(EASED_SENTENCE);
      expect(note).not.toMatch(/睡眠|寝|周期|月経|生理|疲/);
    }
    for (const plain of [
      callVariables(await buildDayPlan({ ...day, level: "steady", score: 60 })).condition_note,
      callVariables(await buildDayPlan({ ...day, level: null, score: null })).condition_note,
    ]) expect(plain).not.toContain("4回");
  });
});


function profileFor() {
  return {
    ...DEFAULT_PROFILE, defaultWakeMinute: profile.wake_minutes, preferredBedtimeMinute: 0,
  };
}
