import { DEFAULT_PLACEMENT_HABIT, DEFAULT_PROFILE } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables } from "../src/call-context";
import { buildDayPlan, stepLoad, type DayPlanInput } from "../src/day-plan";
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

describe("締切までの配分(future)", () => {
  it("future も easeToday も無いとき、応答に spread は付かず、今日の置き方は変わらない", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", steps(7)), task("b", null, steps(3))];
    const plan = await buildDayPlan({ ...base, tasks });
    expect(plan).not.toHaveProperty("spread");
    expect(taskMinutes(plan, "a")).toBe(50);
    expect(taskMinutes(plan, "b")).toBe(50);
    expect(await buildDayPlan({ ...base, tasks, easeToday: false })).toEqual(plan);
  });

  it("180分で締切が7日後のとき、今日1歩以上を置く", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", [25, 25, 25, 25, 25, 25, 15, 15])];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]).toMatchObject({ taskId: "a", remainingMinutes: 180, unplacedMinutes: 0, horizonComplete: true });
  });

  it("残り200分で締切が10日先のとき、今日1歩を置く", async () => {
    const tasks = [task("a", "2026-12-21T18:00:00+09:00", steps(8))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]?.days[0]).toEqual({ date: "2026-12-11", minutes: 25 });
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

  it("spread の日ごとの分数は未完了の歩の合計で、全体では残りと一致する", async () => {
    const tasks = [task("a", "2026-12-16T18:00:00+09:00", [20, 25, 15, 25, 20, 25, 15, 25]), task("b", "2026-12-14T18:00:00+09:00", steps(5))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(plan.spread).toHaveLength(2);
    for (const item of plan.spread ?? []) {
      const sizes = first(tasks.filter((candidate) => candidate.id === item.taskId)).fm_task_steps.map((step) => step.minutes);
      const prefixes = new Set(sizes.map((_, index) => sizes.slice(0, index + 1).reduce((sum, value) => sum + value, 0)));
      let cumulative = 0;
      for (const day of item.days) {
        cumulative += day.minutes;
        expect(prefixes.has(cumulative)).toBe(true);
      }
      expect(cumulative + item.unplacedMinutes).toBe(item.remainingMinutes);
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
    expect(item.days[0]).toEqual({ date: "2026-12-11", minutes: 100 });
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

  it("先の日の空きは、日ごとに先頭から250分に切り、明日から through までを覆う", () => {
    const available = futureAvailabilityFor({
      date: "2026-12-11", timeZone, profile: profileFor(), reserveMorningPrep: false, through: "2026-12-13", busy: [],
    });
    expect(available.knownThrough).toBe("2026-12-14T00:00:00+09:00");
    const minutesOn = (date: string) => available.intervals.filter((interval) => interval.start.startsWith(date))
      .reduce((sum, interval) => sum + (Date.parse(interval.end) - Date.parse(interval.start)) / 60_000, 0);
    expect(new Set(available.intervals.map((interval) => interval.start.slice(0, 10)))).toEqual(new Set(["2026-12-12", "2026-12-13"]));
    expect([minutesOn("2026-12-12"), minutesOn("2026-12-13")]).toEqual([250, 250]);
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
