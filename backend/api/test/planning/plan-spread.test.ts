import { describe, expect, it } from "vitest";
import { buildCallVariables } from "../../src/calls/call-context";
import { stepLoad } from "../../src/tasks/task-actions";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { futureAvailabilityFor } from "../../src/planning/future-days";
import type { ProfileRow, TaskWithSteps } from "../../src/models";
import { fakeNode, project } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";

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
const taskMinutes = (plan: Awaited<ReturnType<typeof buildDayPlan>>, id: string) =>
  focusOf(plan).filter((block) => block.taskId === id).reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);

describe("通話用の締切の見通し", () => {
  const due = "2026-12-13T18:00:00+09:00";
  const day = { ...base, future: future("2026-12-15") };
  const risk = async (count: number, dueAt = due, options: Partial<DayPlanInput> = {}) =>
    first((await buildDayPlan({ ...day, ...options, tasks: [task("資料", dueAt, steps(count))] })).deadlineRisks);

  it.each([[18, "on_track"], [19, "tight"], [21, "tight"], [22, "behind"]] as const)(
    "3日の上限675分に対して、25分の行動%i個と余白で%s", async (count, level) => {
      expect((await risk(count)).level).toBe(level);
    });

  it("翌日と翌々日が25分しか空かないときは、実際の空きの65%で調整する", async () => {
    const busy = ["12", "13"].flatMap(d => {
      const at = (clock: string) => `2026-12-${d}T${clock}:00+09:00`;
      return [{ start: at("00:00"), end: at("09:00") }, { start: at("09:25"), end: at("23:59") }]
        .map(span => ({ ...span, noTaskOnly: true, title: "" }));
    });
    const options = { future: future("2026-12-13", busy) };
    expect((await risk(7, due, options)).level).toBe("on_track");
    expect((await risk(8, due, options)).level).toBe("tight");
    expect(await risk(9, due, options)).toMatchObject({ level: "behind", shortageMinutes: 24 });
  });

  it("25分の行動と余白が入る境目を守り、先の締切が使った分を再利用しない", async () => {
    const at = (m: number) => `2026-12-11T09:${String(m)}:00+09:00`;
    expect(await risk(1, at(31))).toMatchObject({ level: "behind", shortageMinutes: 1 });
    expect((await risk(1, at(32))).level).toBe("tight");
    const plan = await buildDayPlan({ ...day, tasks: [task("後", at(35), [25]), task("先", at(32), [25])] });
    expect(plan.deadlineRisks).toEqual([{ taskId: "後", level: "behind", shortageMinutes: 28 }, { taskId: "先", level: "tight" }]);
  });

  it("合意の25分を上限と残りからそれぞれ一度だけ引く", async () => {
    const held = { ...task("原稿", due, [25, 25]), planned_at: now };
    const plan = await buildDayPlan({ ...day, tasks: [held] });
    expect(plan.decision.usedMinutes).toBe(25);
    expect(plan.decision.blocks[0]?.agreed).toBe(true);
    expect(plan.spread?.[0]).toMatchObject({ remainingActions: 2, remainingMinutes: 50, todayActions: 1, unplacedActions: 0 });
  });

  it("現地23:59の締切は前日の就寝まで。締切当日の約束を勝手に前倒ししない", async () => {
    expect((await risk(11, "2026-12-12T14:59:00Z")).level).toBe("behind");
    expect((await risk(11, "2026-12-12T14:58:00Z")).level).toBe("on_track");
    const late = { ...task("資料", "2026-12-13T14:59:00Z", [25]), planned_at: "2026-12-13T09:00:00+09:00" };
    const plan = await buildDayPlan({ ...day, tasks: [late] });
    expect(plan.spread?.[0]).toMatchObject({ days: [], unplacedMinutes: 25 });
  });

  it("日付だけで今日が締切の作業も、前日が過ぎていれば今日の空きに入る", async () => {
    const item = task("今日提出", "2026-12-11T23:59:00+09:00", steps(1));
    const plan = await buildDayPlan({ ...day, tasks: [item] });
    expect(plan.decision.next.kind).toBe("start");
    expect(plan.spread?.[0]).toMatchObject({
      days: [{ date: plan.date, actionCount: 1, minutes: 25 }], unplacedMinutes: 0,
    });
    expect(plan.decision.outlooks[0]).toMatchObject({ shortageMinutes: 0, outlook: "ok" });
    expect(focusOf(plan).every(block => block.end <= Date.parse(plan.windDownAt))).toBe(true);
    const night = await buildDayPlan({ ...day, tasks: [item], now: "2026-12-11T23:30:00+09:00" });
    expect(focusOf(night)).toEqual([]);
    expect(night.spread?.[0]).toMatchObject({ days: [], unplacedMinutes: 25 });
    const expired = await buildDayPlan({ ...day, tasks: [item], now: "2026-12-12T09:00:00+09:00" });
    expect(expired.decision.outlooks[0]?.outlook).toBe("overdue");
    expect(focusOf(expired)).toEqual([]);
  });

  it("既定の分数でも見通しを出し、空の木・締切なし・取得範囲外を区別する", async () => {
    const tasks = [task("仮", due, []), { ...task("空", due, [1]), fm_task_nodes: [] },
      { ...task("分解失敗", due, [1, 2]), decompose_failed: true }, task("未定", null, [1]),
      task("範囲外", "2026-12-16T18:00:00+09:00", steps(80)), { ...task("完了", due, [25]), completed_at: now }];
    const plan = await buildDayPlan({ ...day, tasks });
    expect(plan.decision.outlooks.map(o => [o.taskId, o.estimated, o.outlook])).toEqual([
      ["仮", true, "ok"], ["分解失敗", true, "ok"], ["範囲外", true, "unknown"],
    ]);
    expect(plan.deadlineRisks.filter(r => r.level === "unknown").map(r => r.taskId)).toEqual(["空", "未定", "範囲外"]);
    expect(plan.spread?.find(s => s.taskId === "範囲外")?.horizonComplete).toBe(false);
  });

  async function variables(tasks: TaskWithSteps[], kind: "morning" | "evening" = "morning") {
    const plan = await buildDayPlan({ ...day, level: "low", tasks });
    return buildCallVariables({ plan, tasks, deadlineRisks: plan.deadlineRisks, now, profile, timeZone, kind,
      memories: [], localMemories: [], taskWeights: [], categories: [], recentSummaries: [] });
  }

  it("不足は通話にも出し、体調や点数は見通しに含めない", async () => {
    const result = await variables([task("発表資料", "2026-12-11T09:20:00+09:00", [25])]);
    expect(result.deadline_risk).toContain("12分");
    expect(result.deadline_risk).not.toMatch(/余裕|体調|点数|睡眠|心拍|low/u);
    const unknown = await variables([task("調査", "2026-12-16T15:00:00+09:00", steps(80)), task("原稿", due, [])]);
    expect(unknown.deadline_risk).toBe("締切までの見通しは未確認");
    expect(unknown.open_tasks).toContain("原稿（締切 12/13 18:00、量は未確認");
    const privateTitle = await variables([task("体調の記録", due, steps(22)), task("余裕の点数", due, steps(22))]);
    expect(privateTitle.deadline_risk).toContain("タスク");
    expect(privateTitle.deadline_risk).not.toMatch(/体調|余裕|点数/u);
  });

  it("今日の枠がない場合は見送りと決めつけず、既存の約束も変えない", async () => {
    const result = await variables([{ ...task("確認", due, [25]), planned_at: "2026-12-13T09:00:00+09:00" }], "evening");
    expect(result.deadline_risk).not.toContain("見送り");
    expect(result.open_tasks).toContain("12/13 09:00 から");
    expect(result.proposed_plan).not.toContain("次は");
    expect(result.call_goal).not.toContain("次の開始候補");
  });

  it("今の合意を先頭にし、締切の迫る作業は見通しに残す", async () => {
    const other = { ...task("整理", null, [25]), planned_at: now };
    const result = await variables([other, task("提出", "2026-12-11T09:50:00+09:00", [25])]);
    expect(result.proposed_plan).toContain("次は09:00 整理「整理の一歩1」");
    expect(result.deadline_risk).toContain("提出");
    expect(result.open_tasks).toContain("整理（12/11 09:00 から");
  });

  it("締切順に最大3件。置けないものを提案の時刻にしない", async () => {
    const tasks = [19, 18, 17, 16].map(m => task(`資料${String(m)}`, `2026-12-11T09:${String(m)}:00+09:00`, [25]));
    const result = await variables(tasks);
    expect(result.deadline_risk.split(" / ").map(note => note.split(":")[0])).toEqual(["資料16", "資料17", "資料18"]);
    expect(result.proposed_plan).not.toMatch(/09:\d\d 資料(17|18|19)/u);
  });

  it("合意より前の空きでそのタスクの不足を埋めず、ほかのタスクはその空きを使える", async () => {
    const held = { ...task("原稿", "2026-12-11T15:50:00+09:00", [25, 25]), planned_at: "2026-12-11T15:00:00+09:00" };
    const early = task("先", "2026-12-11T10:00:00+09:00", [25]);
    const before = await buildDayPlan({ ...day, tasks: [held, early] });
    expect(before.decision.outlooks).toMatchObject([
      { taskId: early.id, outlook: "ok", shortageMinutes: 0 },
      { taskId: held.id, outlook: "short", shortageMinutes: 13 },
    ]);
    expect(before.decision.blocks[0]?.taskId).toBe(early.id);
    const just = await buildDayPlan({ ...day, tasks: [{ ...held, due_at: "2026-12-11T16:03:00+09:00" }] });
    expect(just.decision.outlooks[0]).toMatchObject({ outlook: "tight", shortageMinutes: 0 });
  });

  it("日付締切の前日の就寝より後に合意した行動は、分数の不足を明示する", async () => {
    const late = { ...task("資料", "2026-12-13T14:59:00Z", [25]), planned_at: "2026-12-13T09:00:00+09:00" };
    const plan = await buildDayPlan({ ...day, tasks: [late] });
    expect(plan.decision.outlooks[0]).toMatchObject({ outlook: "short", shortageMinutes: 32, todayMinutes: 0 });
  });
});

describe("締切までの配分(future)", () => {
  it("future が無ければ spread を付けず、取得範囲の外の締切を不明にする", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", steps(7))];
    const plan = await buildDayPlan({ ...base, tasks });
    expect(plan).not.toHaveProperty("spread");
    expect(plan.decision.outlooks[0]?.outlook).toBe("unknown");
    expect(await buildDayPlan({ ...base, tasks, easeToday: false })).toEqual(plan);
  });

  it("旧ステップの分数が混ざっても旧形式の既定は25分、目安の端数では分割しない", async () => {
    const tasks = [task("a", "2026-12-18T18:00:00+09:00", [25, 25, 25, 25, 25, 25, 15, 15])];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]).toMatchObject({ taskId: "a", remainingActions: 8, todayActions: 1, unplacedActions: 0, remainingMinutes: 200, unplacedMinutes: 0, horizonComplete: true });
  });

  it("残り8個で締切が10日先のとき、今日1歩を置く", async () => {
    const tasks = [task("a", "2026-12-21T18:00:00+09:00", steps(8))];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(plan.spread?.[0]?.days[0]).toEqual({
      date: "2026-12-11", actionCount: 1, minutes: 25, steps: [{ actionId: "a-s0", minutes: 25, continued: false }],
    });
  });

  it("期限超過は見通しと相談に残し、締切の後に置かない", async () => {
    const tasks = [task("late", "2026-12-10T18:00:00+09:00", steps(6))];
    for (const later of [future("2026-12-25"), undefined]) {
      const plan = await buildDayPlan({ ...base, tasks, future: later });
      expect(plan.blocks).toEqual([]);
      expect(plan.decision.outlooks[0]).toMatchObject({ outlook: "overdue", remedies: ["ask"] });
    }
  });

  it("締切のないタスクは古い軽作業だけを合計25分までにする", async () => {
    const tasks = [task("normal", null, [25]), task("new", null, [25], "light"),
      { ...task("old", null, steps(6), "light"), created_at: "2026-11-30T21:00:00+09:00" }];
    const plan = await buildDayPlan({ ...base, tasks, future: future("2026-12-25") });
    expect(taskMinutes(plan, "old")).toBe(25);
    expect(plan.actionCount).toBe(1);
    expect(plan.spread).toEqual([]);
  });

  it("複数タスクの朝食後の空きを25分ずつ使い、分数と個数を各タスクで保存する", async () => {
    const tasks = ["a", "b", "c"].map((id, index) => task(id, `2026-12-${String(21 + index)}T18:00:00+09:00`, steps(8)));
    const plan = await buildDayPlan({
      ...base, now: "2026-12-11T08:20:00+09:00", tasks, future: future("2026-12-25"),
      events: [{ start: "2026-12-11T12:00:00+09:00", end: "2026-12-11T14:00:00+09:00", title: "" }],
    });
    const morning = focusOf(plan).filter(block => block.end <= Date.parse("2026-12-11T12:00:00+09:00"));
    expect(morning.map(b => b.taskId)).toEqual(["a", "b", "c"]);
    for (const block of morning) expect(block.end - block.start).toBe(25 * 60_000);
    expect(plan.spread).toHaveLength(3);
    for (const item of plan.spread ?? []) {
      expect(item.remainingActions).toBe(8);
      expect(item.remainingMinutes).toBe(200);
      expect(item.days.reduce((sum, d) => sum + d.actionCount, item.unplacedActions)).toBe(8);
      expect(item.days.reduce((sum, d) => sum + d.minutes, item.unplacedMinutes)).toBe(200);
    }
  });

  it.each([{ easeToday: true }, { doneMinutesToday: 125 }])("上限を配分に効かせ、合意した分を後の日に重ねない %j", async limit => {
    const tasks = [
      task("urgent", "2026-12-12T17:00:00+09:00", steps(16)),
      { ...task("agreed", "2026-12-14T18:00:00+09:00", [25]), planned_at: "2026-12-11T13:00:00+09:00" },
    ];
    const plan = await buildDayPlan({ ...base, tasks, ...limit, future: future("2026-12-25") });
    expect(plan.decision.usedMinutes).toBeLessThanOrEqual(plan.decision.limitMinutes);
    expect(plan.spread?.find(item => item.taskId === "agreed")).toMatchObject({
      days: [{ date: plan.date, minutes: 25 }], remainingMinutes: 25, unplacedMinutes: 0,
    });
  });

  it.each(["23:58", "23:59"])("明日%s締切の仕事を止めると、前夜の目標を越えても明日へ回す", async clock => {
    const due = "2026-12-12T" + clock + ":00+09:00";
    const work = { ...task("発表", due, [25]), updated_at: "2026-12-10T09:00:00+09:00" };
    const input = { ...base, tasks: [work], future: future("2026-12-15"),
      questions: { pending: [], answered: new Map<string, string>() },
      declined: [{ actionId: "発表-s0", until: "2026-12-12T04:00:00+09:00" }] };
    const plan = await buildDayPlan(input);
    expect(plan.decision.next.kind).toBe("clear");
    expect(first(plan.spread)).toMatchObject({
      dueAt: due, days: [{ date: "2026-12-12", minutes: 25 }], unplacedMinutes: 0,
    });
    expect(plan.decision.outlooks[0]?.shortageMinutes).toBe(0);
    expect(plan.decision.question).toBeUndefined();
    const blocked = [{ title: "", start: "2026-12-12T04:00:00+09:00", end: due, noTaskOnly: true as const }];
    const full = await buildDayPlan({ ...input, future: future("2026-12-15", blocked) });
    expect(first(full.spread)).toMatchObject({ days: [], unplacedMinutes: 25 });
    expect(full.decision.question).toBeUndefined();
    expect(full.selection).toBeUndefined();
  });

  it("開始直後に今日はここまでとした作業は、開始枠の終了を待たずに明日以降へ回す", async () => {
    const fixed = { ...task("fixed", "2026-12-14T18:00:00+09:00", [25]), planned_at: "2026-12-11T08:55:00+09:00" };
    const input = { ...base, tasks: [fixed], future: future("2026-12-16") };
    const declined = [{ actionId: "fixed-s0", until: "2026-12-12T04:00:00+09:00" }];
    const plan = await buildDayPlan({ ...input, declined });
    expect(plan.decision.conflicts).toEqual([]);
    expect(plan.decision.blocks).toEqual([]);
    expect(first(plan.spread)).toMatchObject({
      todayActions: 0, remainingActions: 1, unplacedMinutes: 0, days: [{ date: "2026-12-12", minutes: 25 }],
    });
    const after = await buildDayPlan({ ...input, declined, now: "2026-12-11T09:20:00+09:00" });
    expect(after.spread).toEqual(plan.spread);
  });

  it("途中の申告で週をまたぐ分量を組み直し、実働だけで行動の完了を推測しない", async () => {
    const report = taskRow({ due_at: "2027-01-20T17:00:00+09:00" });
    const action = fakeNode(report, "原稿を書く", { minutes: 120, minutes_source: "stated" });
    fakeNode(report, "原稿を読む", { minutes: 25, minutes_source: "stated" });
    project(report);
    const replan = async (when: string) => first((await buildDayPlan({
      ...base, tasks: [report], now: when, doneMinutesToday: 10, future: future("2027-01-22"),
    })).spread);
    expect(await replan(now)).toMatchObject({ remainingActions: 2, remainingMinutes: 145 });
    action.progress_percent = 50;
    for (const when of [now, "2026-12-21T09:00:00+09:00"]) {
      const allocation = await replan(when);
      expect(allocation).toMatchObject({ remainingActions: 2, remainingMinutes: 85, unplacedMinutes: 0 });
      expect(allocation.days.reduce((sum, day) => sum + day.minutes, 0)).toBe(85);
      expect(allocation.days.every(day => day.date >= when.slice(0, 10) && day.date <= "2027-01-20")).toBe(true);
    }
    action.done_at = "2026-12-21T11:00:00+09:00";
    expect(await replan("2026-12-21T11:00:00+09:00")).toMatchObject({ remainingActions: 1, remainingMinutes: 25 });
  });

  it("点数なしで明日の重い作業が1つ残ると、見通しと配分と締切の質問が同じ不足を伝える", async () => {
    const report = taskRow({ due_at: "2026-12-12T15:00:00+09:00" });
    for (const title of ["前半の練習", "後半の練習"]) {
      fakeNode(report, title, { minutes: 45, minutes_source: "stated", demand_cognitive: 3, splittable: false });
    }
    project(report);
    const plan = await buildDayPlan({
      ...base, rest: "short", tasks: [report], questions: {
        pending: [], answered: new Map(), previous: new Map([[report.id, { outlook: "tight" }]]),
      },
      future: future("2026-12-13", [
        { start: "2026-12-12T09:30:00+09:00", end: "2026-12-12T12:30:00+09:00", title: "", noTaskOnly: true },
      ]),
    });
    expect(first(plan.spread)).toMatchObject({ unplacedMinutes: 45, days: [{ date: "2026-12-12", minutes: 45 }] });
    expect(plan.deadlineRisks).toEqual([{ taskId: report.id, level: "behind", shortageMinutes: 45 }]);
    expect(plan.decision.outlooks[0]?.remedies).toContain("ask");
    expect(plan.decision.alternatives).toContainEqual({
      kind: "deadline", taskId: report.id, extendDays: 1, resolves: true, shortageAfter: 0,
    });
    expect(plan.decision.question).toMatchObject({ topic: "shortage", taskId: report.id });
    expect(plan.decision.question?.text).toContain("45分");
  });

  it.each(["unknown", "very_short"] as const)("睡眠が%sのとき、連続作業を置ける日と不足を配分に合わせる", async rest => {
    const report = taskRow({ due_at: "2027-01-01T18:00:00+09:00" });
    fakeNode(report, "通しの練習", { minutes: 60, minutes_source: "stated", demand_cognitive: 3, splittable: false });
    project(report);
    const input = { ...base, tasks: [report], future: future("2027-01-01") };
    const pending = await buildDayPlan({ ...input, rest });
    const date = rest === "unknown" ? "2026-12-11" : "2026-12-12";
    expect(first(pending.spread)).toMatchObject({ days: [{ date, minutes: 60 }], unplacedMinutes: 0, horizonComplete: true });
    expect(pending.decision.outlooks).toMatchObject([{ shortageMinutes: 0, remedies: [] }]);
    const ready = await buildDayPlan({ ...input, now: "2026-12-12T09:00:00+09:00", rest: "usual" });
    expect(first(ready.spread)).toMatchObject({ days: [{ date: "2026-12-12", minutes: 60 }], unplacedMinutes: 0 });
    const blocked = await buildDayPlan({ ...input, rest, future: future("2027-01-01", [
      { start: "2026-12-12T00:00:00+09:00", end: "2027-01-01T23:59:00+09:00", title: "", noTaskOnly: true },
    ]) });
    const missing = rest === "very_short" ? 60 : 0;
    expect(first(blocked.spread).unplacedMinutes).toBe(missing);
    expect(blocked.decision.outlooks).toMatchObject([{ outlook: missing ? "short" : "ok", shortageMinutes: missing }]);
  });

  it("先の日は午後の空きを残し、取得期間は今日から6週間までにする", () => {
    const available = futureAvailabilityFor({ ...base, future: future("2027-03-01") }, "2026-12-11");
    expect(available).toHaveLength(42);
    expect(available.at(-1)?.date).toBe("2027-01-22");
    for (const day of available) {
      expect(day.freeMinutes).toBeGreaterThan(250);
      expect(day.capacity).toMatchObject({ source: "legacy", time: 0.75, missing: ["sleep"] });
      expect(day.free.some(w => w.end > Date.parse(day.date + "T15:00:00+09:00"))).toBe(true);
    }
  });

  it("年末の休みをまたいで1月の締切までに配り、終えた一歩を次の計画から除く", async () => {
    const report = task("初稿", "2027-01-20T16:00:00+09:00", steps(5));
    const closed = {
      start: "2026-12-11T04:00:00+09:00", end: "2027-01-04T04:00:00+09:00", title: "", noTaskOnly: true,
    };
    const candidate = (through: string, end = closed.end) => buildDayPlan({
      ...base, tasks: [report], events: [closed], future: future(through, [{ ...closed, end }]),
    });
    const partial = first((await candidate("2026-12-25")).spread);
    expect(partial).toMatchObject({ horizonComplete: false, days: [], unplacedActions: 5 });
    const initial = await candidate("2027-01-22");
    const before = first(initial.spread);
    expect(before).toMatchObject({ horizonComplete: true, remainingActions: 5, unplacedActions: 0, unplacedMinutes: 0 });
    expect(before.days.every(day => day.date >= "2027-01-04" && day.date <= "2027-01-20")).toBe(true);
    expect(before.days.reduce((sum, day) => sum + day.minutes, 0)).toBe(125);
    first(report.fm_task_steps).done_at = now;
    const revised = await candidate("2027-01-22", "2027-01-07T04:00:00+09:00");
    const after = first(revised.spread);
    expect(after.days.every(day => day.date >= "2027-01-07" && day.date <= "2027-01-20")).toBe(true);
    expect(after).toMatchObject({ remainingActions: 4, remainingMinutes: 100, unplacedActions: 0, unplacedMinutes: 0 });
    const ids = revised.assignments?.flatMap(entry => entry.actions.map(action => action.actionId));
    expect(ids).toEqual(report.fm_task_steps.slice(1).map(step => step.id));
    expect(revised.slotContext.days).toHaveLength(2);
  });

  it("noTaskOnly の先の日の区間は生活の時間として保護し、食事と起床の推定を変えない", () => {
    const block = { start: "2026-12-12T09:00:00+09:00", end: "2026-12-12T09:30:00+09:00", title: "" };
    const after = (busy: typeof base.events) => first(futureAvailabilityFor({ ...base, prepMinutes: 30, future: future("2026-12-12", busy) }, "2026-12-11"));
    const quiet = after([]);
    const living = after([{ ...block, noTaskOnly: true }]);
    expect(living.dayStart).toBe(quiet.dayStart);
    expect(living.freeMinutes).toBe(quiet.freeMinutes - 30);
    expect(after([block]).freeMinutes).toBeLessThan(living.freeMinutes);
  });

  it("次の5分刻みより前は使わず、生活の時間帯と締切の境目を守る", async () => {
    const busy = [{ start: "2026-12-11T07:00:00+09:00", end: "2026-12-11T09:03:00.123+09:00", title: "", noTaskOnly: true }];
    const candidate = (time: string) => buildDayPlan({ ...base, events: busy, tasks: [task("a", "2026-12-11T" + time + "+09:00", [25])] });
    expect((await candidate("09:30:00")).decision.blocks[0]?.start).toBe(Date.parse("2026-12-11T09:05:00+09:00"));
    expect((await candidate("09:14:59.999")).decision.blocks).toEqual([]);
    expect((await candidate("09:15:00")).decision.blocks[0]?.end).toBe(Date.parse("2026-12-11T09:15:00+09:00"));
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
      days: [{ date: "2026-12-12", actionCount: 1, minutes: 25,
        steps: [{ actionId: "a-s0", minutes: 25, continued: false }] }],
      unplacedActions: 0, unplacedMinutes: 0, horizonComplete: true,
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
    const day = { ...base, doneMinutesToday: 300, future: future("2026-12-13"), tasks: [agreed, task("b", "2026-12-13T18:00:00+09:00", [25])] };
    const avoid = { created_at: now, context: { startMinute: 0, endMinute: 600, weekdays: [7], stance: "avoid" as const, load: "any" as const } };
    const suits = { created_at: now, context: { ...avoid.context, startMinute: 630, endMinute: 690, stance: "suits" as const } };
    const placed = (plan: Awaited<ReturnType<typeof buildDayPlan>>) =>
      plan.assignments?.find(a => a.taskId === "b")?.actions[0]?.start;
    expect(placed(await buildDayPlan({ ...day, timePreferences: [avoid] }))).toBe(Date.parse("2026-12-12T10:00:00+09:00"));
    expect(placed(await buildDayPlan({ ...day, timePreferences: [avoid, suits] }))).toBe(Date.parse("2026-12-12T10:30:00+09:00"));
    const late = { ...suits, context: { ...suits.context, startMinute: 990, endMinute: 1050 } };
    const morning = await buildDayPlan({ ...day, timePreferences: [avoid, late] });
    expect(placed(morning)).toBe(Date.parse("2026-12-12T10:00:00+09:00"));
    expect(morning).not.toHaveProperty("tomorrowStart");
    const early = await buildDayPlan({
      ...day, future: future("2026-12-13", [{ start: "2026-12-12T04:00:00+09:00", end: "2026-12-12T06:30:00+09:00", title: "" }]),
      timePreferences: [{ ...avoid, context: { ...avoid.context, startMinute: 390, endMinute: 480 } }],
    });
    expect(placed(early)).toBe(Date.parse("2026-12-12T08:00:00+09:00"));
    expect(early.slotContext.days[1]?.free[0]?.start).toBe("2026-12-12T08:00:00+09:00");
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
  const day = { ...base, tasks: [task("a", "2026-12-14T18:00:00+09:00", steps(12))] };
  it("旧入力では点数がない日にも効き、rest があれば重ねて抑えない", async () => {
    const eased = await buildDayPlan({ ...day, level: null, score: null, easeToday: true });
    expect(eased.decision.limitMinutes).toBe(180);
    expect(eased.pacing).toMatchObject({ eased: true, breakMinutes: 10 });
    const usual = await buildDayPlan({ ...day, rest: "short" });
    expect(await buildDayPlan({ ...day, rest: "short", easeToday: true })).toEqual(usual);
    expect(usual.decision.limitMinutes).toBe(240);
    expect(usual.pacing.eased).toBe(false);
    expect(await buildDayPlan({ ...day, easeToday: false })).toEqual(await buildDayPlan(day));
  });

  it("通話には抑える理由も、固定回数も含めない", async () => {
    for (const score of [null, 60]) {
      const plan = await buildDayPlan({ ...day, score, easeToday: true });
      const variables = buildCallVariables({ kind: "morning", now, timeZone, profile, plan, tasks: day.tasks, categories: [],
        recentSummaries: [], memories: [], localMemories: [], taskWeights: [] });
      expect(variables.condition_note).not.toMatch(/睡眠|寝|周期|月経|生理|疲|4回/);
      expect(variables.condition_note).toContain("理由は説明しない");
    }
  });
});
