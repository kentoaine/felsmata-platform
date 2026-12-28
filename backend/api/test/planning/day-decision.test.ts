import { expect, it } from "vitest";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { dayInput } from "../../src/planning/day-input";
import { fakeNode } from "../tasks/fake-task-tree";
import { instant, scenes, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";

const minute = 60_000;
const at = (clock: string) => Date.parse(instant(clock));

it("本人が完了にした一歩か承認済みの途中経過があれば、課題を始める日は出さない", async () => {
  const task = taskRow({ title: "発表資料", due_at: instant("18:00") });
  const first = fakeNode(task, "見出し");
  fakeNode(task, "図を描く", { position: 1 });
  const input = { ...studentDay("08:00", "usual"), tasks: [task] };
  expect((await buildDayPlan(input)).decision.startBy).toEqual([{ taskId: task.id, day: "2026-12-07", state: "today" }]);
  first.progress_percent = 25;
  expect((await buildDayPlan(input)).decision.startBy).toEqual([{ taskId: task.id, day: null, state: "started" }]);
  first.progress_percent = 0;
  first.done_at = instant("07:30");
  expect((await buildDayPlan(input)).decision.startBy).toEqual([{ taskId: task.id, day: null, state: "started" }]);
});

it.each(scenes)("%s %s の画面・通話の予定と締切が同じ結論になる", async (clock, rest) => {
  const input = studentDay(clock, rest);
  const plan = await buildDayPlan(input);
  const { decision } = plan;
  expect(decision.restKnown).toBe(rest !== "unknown");
  if (rest === "unknown") {
    expect(input.dayStart).toBeUndefined();
    expect(decision.bands).toContainEqual({ start: at("08:30"), end: at("12:30"), band: 3 });
  }
  expect(decision.blocks.length).toBeGreaterThan(0);
  const focus = plan.blocks.filter(b => b.kind === "focus");
  expect(focus).toEqual(decision.blocks.map(({ start, end, taskId, actionId, title }) =>
    ({ kind: "focus", start, end, taskId, stepId: actionId, title })));
  expect(plan.actionCount).toBe(new Set(focus.map(b => b.stepId)).size);
  for (const block of focus) {
    expect(block.start).toBeGreaterThanOrEqual(at(clock));
    expect(block.end).toBeLessThanOrEqual(Date.parse(plan.windDownAt) - 30 * minute);
    for (const event of input.events) {
      expect(block.end <= Date.parse(event.start) - 5 * minute || block.start >= Date.parse(event.end) + 10 * minute).toBe(true);
    }
  }
  const { next } = decision;
  expect("block" in next).toBe(true);
  if ("block" in next) {
    const { taskId, actionId, title, start } = next.block;
    expect(plan.nextAction).toEqual({ taskId, nodeId: actionId, title, start });
  }
  for (const row of decision.outlooks) {
    const spread = plan.spread?.find(s => s.taskId === row.taskId);
    expect(spread?.days.find(d => d.date === plan.date)?.minutes ?? 0).toBe(row.todayMinutes);
    expect(plan.deadlineRisks.find(r => r.taskId === row.taskId)?.shortageMinutes ?? 0).toBe(row.shortageMinutes);
  }
  if (clock === "21:30") {
    expect(plan.windDownAt).toBe(instant("22:30"));
    expect(next).toMatchObject({ kind: "wait", block: { actionId: "A0", starter: true, start: at("21:45"), end: at("21:55") } });
    expect(decision.outlooks[0]).toMatchObject({ taskId: "A", outlook: "short", shortageMinutes: 43, estimated: true });
    const withDinner = await buildDayPlan({ ...input, meals: { dinner: 19 * 60 } });
    expect(withDinner.decision.next).toMatchObject({ kind: "start", block: { actionId: "A0", start: at(clock), end: at("21:40") } });
    expect(withDinner.decision.outlooks[0]?.shortageMinutes).toBe(43);
    const phone = { ...input, sleep: [], axes: undefined, level: undefined, score: undefined };
    const withoutSleepTimes = await buildDayPlan(phone);
    const empty = await buildDayPlan({ ...phone, tasks: [] });
    expect(withoutSleepTimes.decision.next).toEqual(next);
    expect(withoutSleepTimes.decision.outlooks[0]?.shortageMinutes).toBe(43);
    expect(withoutSleepTimes.windDownAt).toBe(empty.windDownAt);
  }
});

it("短眠の朝は重い作業を続けず、睡眠の記録がなければふだんと同じ帯を使う", async () => {
  const normal = studentDay("08:00", "usual");
  const usual = await buildDayPlan({
    ...normal, sleep: normal.sleep.map(n => ({ ...n, start: n.date + "T00:00:00+09:00" })),
  });
  const short = await buildDayPlan(studentDay("08:00", "very_short"));
  expect(usual.decision.blocks).not.toEqual(short.decision.blocks);
  const blocks = short.decision.blocks;
  const heavy = blocks.filter(b => b.need === 3);
  for (const [index, b] of heavy.entries()) {
    const prior = heavy[index - 1];
    expect(b.end - b.start).toBeLessThanOrEqual(25 * minute);
    if (prior && b.start < prior.end + 60 * minute) {
      expect(blocks.some(light => light.need === 1 && light.start >= prior.end && light.end <= b.start)).toBe(true);
    }
  }
  const legacy = { ...studentDay("08:00", "unknown"), rest: undefined, score: 90, level: "good" as const };
  const unknown = await buildDayPlan(legacy);
  expect(unknown.decision.restKnown).toBe(false);
  expect(unknown.decision.bands).toEqual(usual.decision.bands);
  for (const [sleep, rest] of [["low", "short"], ["mid", "usual"], ["high", "usual"]] as const) {
    const old = await buildDayPlan({ ...legacy, axes: { sleep } });
    const modern = await buildDayPlan({ ...legacy, rest, easeToday: true });
    expect(old.decision).toEqual(modern.decision);
  }
});

function day(): DayPlanInput {
  const task = taskRow({ title: "原稿", due_at: instant("15:00"), load: "normal" });
  fakeNode(task, "本文を書く", { minutes: 45, minutes_source: "stated", splittable: true });
  const reply = taskRow({ title: "メール", load: "light", due_at: null });
  fakeNode(reply, "返信を書く", { minutes: 5, minutes_source: "stated" });
  return { ...studentDay("09:00", "usual"), tasks: [task, reply], events: [] };
}

it("予定の10分後から次の予定の5分前に残る5分で、返信を終えられる", async () => {
  const input = day();
  const plan = await buildDayPlan({ ...input, events: [
    { title: "", start: instant("08:30"), end: instant("09:00") },
    { title: "", start: instant("09:20"), end: instant("10:30") },
  ] });
  expect(plan.decision.next).toMatchObject({ kind: "wait", block: { title: "返信を書く", start: at("09:10"), end: at("09:15") } });
});

it("今は無理・軽いのに・疲れたを端末の入力で受け、次の1つを変える", async () => {
  const input = day();
  const first = (await buildDayPlan(input)).decision.next;
  if (first.kind !== "start") throw new Error("開始できる行動が必要");
  expect(first.block.end).toBe(at("09:45"));
  const { actionId } = first.block;
  const reply = async (changes: object) => buildDayPlan({ ...input, ...dayInput.parse({ ...input, ...changes }) });
  const no = await reply({ declined: [{ actionId, until: instant("10:00") }] });
  expect(no.decision.next).toMatchObject({ kind: "start", block: { title: "返信を書く" } });
  const light = await reply({ lighterUntil: instant("10:00") });
  expect(light.decision.next).toMatchObject({ kind: "start", block: { actionId, end: at("09:10") } });
  const tired = await reply({ tiredAt: input.now });
  expect(tired.decision.next).toEqual({ kind: "rest", until: at("09:15") });
  expect(tired.nextAction).toBeNull();
});

it("分割した行動を1個と数え、残りの分を明日以降に配っても個数と分数が保存される", async () => {
  const task = taskRow({ due_at: "2026-12-08T18:00:00+09:00" });
  fakeNode(task, "本文を書く", { minutes: 120, minutes_source: "stated", splittable: true });
  const plan = await buildDayPlan({ ...day(), tasks: [task] });
  expect(plan.decision.blocks.length).toBeGreaterThan(1);
  expect(plan.actionCount).toBe(1);
  const item = plan.spread?.[0];
  expect(item).toMatchObject({ remainingActions: 1, remainingMinutes: 120, unplacedMinutes: 0, todayActions: 1 });
  expect(item?.days.reduce((sum, d) => sum + d.minutes, 0)).toBe(120);
  expect(item?.days.reduce((sum, d) => sum + d.actionCount, 0)).toBe(1);
});

it("開始だけを決めた長い行動は最初の一片を確保し、衝突した約束を別の時刻へ動かさない", async () => {
  const task = taskRow({ planned_at: instant("10:00"), due_at: instant("15:00") });
  fakeNode(task, "本文を書く", { minutes: 80, minutes_source: "stated", splittable: true });
  const input = { ...day(), tasks: [task] };
  const plan = await buildDayPlan(input);
  expect(plan.decision.blocks[0]).toMatchObject({ start: at("10:00"), end: at("10:50"), agreed: true });
  const conflict = await buildDayPlan({ ...input, events: [{ title: "", start: instant("10:00"), end: instant("11:00") }] });
  expect(conflict.decision.blocks).toEqual([]);
  expect(conflict.decision.conflicts).toEqual([{ actionId: task.fm_task_nodes[0]?.id, start: at("10:00") }]);
});

it("場所が変わる予定の前後は15分空け、指定の場所でしかできない行動を守る", async () => {
  const task = taskRow({ due_at: instant("16:00") });
  fakeNode(task, "確認する", { minutes: 15, minutes_source: "stated", place: "work" });
  const plan = await buildDayPlan({
    ...day(), tasks: [task], events: [{ start: instant("10:00"), end: instant("11:00"), title: "", place: { kind: "away" } }],
    places: [{ start: instant("08:00"), end: instant("10:00"), kind: "home" },
      { start: instant("11:00"), end: instant("16:00"), kind: "work" }],
  });
  expect(plan.blocks[0]).toMatchObject({ start: at("11:15"), end: at("11:30"), where: { kind: "work" } });
  expect(plan.slotContext.days[0]?.free[0]?.end).toBe(instant("09:45"));
});

it("取得できた日より遠い締切があっても、今日の不足は判定する", async () => {
  const first = taskRow({ due_at: instant("09:10") });
  fakeNode(first, "書く", { minutes: 45, minutes_source: "stated" });
  const far = taskRow({ due_at: "2027-01-15T17:00:00+09:00" });
  fakeNode(far, "読む");
  const plan = await buildDayPlan({ ...day(), tasks: [first, far] });
  expect(plan.decision.outlooks.map(row => row.outlook)).toEqual(["short", "unknown"]);
  expect(plan.deadlineRisks.map(row => row.level)).toEqual(["behind", "unknown"]);
});

it("時刻を決めた5分の行動を、負荷を抑えた通話の先頭と空きの長さにも使う", async () => {
  const fixed = taskRow({ title: "返信", planned_at: instant("09:00") });
  fakeNode(fixed, "返す", { minutes: 5, minutes_source: "stated" });
  const urgent = taskRow({ title: "原稿", due_at: instant("09:25") });
  fakeNode(urgent, "書く", { minutes: 45, minutes_source: "stated" });
  const input = { ...day(), tasks: [urgent, fixed], events: [
    { title: "", noTaskOnly: true, start: instant("09:10"), end: instant("10:00") },
  ] };
  const plan = await buildDayPlan(input);
  const { buildCallVariables } = await import("../../src/calls/call-context");
  const common = { ...input, plan, deadlineRisks: plan.deadlineRisks,
    memories: [], recentSummaries: [], localMemories: [], taskWeights: [], categories: [] };
  for (const kind of ["morning", "nudge", "checkin", "manual", "evening"] as const) {
    const vars = buildCallVariables({ ...common, kind });
    expect(vars.proposed_plan).toContain("次は09:00 返信「返す」（5分）");
    expect(vars.next_action).toContain("「返す」（5分）");
    expect(vars.deadline_risk).toContain("52分");
  }
  expect(plan.slotContext.days[0]).toMatchObject({ blockMinutes: 5 });
  expect(plan.slotContext.days[0]?.free).toContainEqual({ start: instant("09:05"), end: instant("09:10") });
  expect(plan.slotContext.days[1]?.blockMinutes).toBe(5);
  const tired = await buildDayPlan({ ...input, tasks: [urgent], tiredAt: input.now });
  expect(buildCallVariables({ ...common, plan: tired, kind: "morning" }).proposed_plan).not.toContain("次は");
});

it("5分の約束の終了後は過去の枠を予約せず、残りの行動を新たに提案する", async () => {
  const task = taskRow({ planned_at: instant("08:50"), due_at: instant("12:00") });
  fakeNode(task, "返信", { minutes: 5, minutes_source: "stated" });
  const plan = await buildDayPlan({ ...day(), tasks: [task] });
  expect(plan.decision.conflicts).toEqual([]);
  expect(plan.decision.next).toMatchObject({ kind: "start", block: { start: at("09:00"), end: at("09:05"), agreed: false } });
});

it("締切のない行動も通話と計画で個人の補正後の分数が一致する", async () => {
  const task = taskRow({ title: "資料", kind: "slides", load: "light" });
  fakeNode(task, "図を探す", { minutes: 10, minutes_source: "llm" });
  const input = { ...day(), tasks: [task], ratios: new Map([["slides", 2]]) };
  const plan = await buildDayPlan(input);
  const { buildCallVariables } = await import("../../src/calls/call-context");
  const call = buildCallVariables({ ...input, ...plan, plan, kind: "morning",
    memories: [], recentSummaries: [], localMemories: [], taskWeights: [], categories: [] });
  expect(plan.decision.usedMinutes).toBe(20);
  expect(call.proposed_plan).toContain("（20分）");
  expect(call.next_action).toContain("（20分）");
  expect(call.opening_line).not.toContain("残り");
});

it("明日の空きが続きの10分にしか合わないとき、今日の50分をそのまま移す候補にしない", async () => {
  const task = taskRow({ due_at: "2026-12-08T09:50:00+09:00" });
  const draft = fakeNode(task, "本文", { minutes: 60, minutes_source: "stated", splittable: true });
  const busy = ([["04:00", "09:00"], ["09:30", "10:00"], ["10:30", "11:00"], ["11:30", "23:59"]] as const)
    .map(([start, end]) => ({ title: "", noTaskOnly: true,
      start: `2026-12-08T${start}:00+09:00`, end: `2026-12-08T${end}:00+09:00` }));
  const plan = await buildDayPlan({ ...day(), tasks: [task], doneMinutesToday: 250, future: { through: "2026-12-08", busy } });
  expect(plan.decision.blocks).toMatchObject([{ start: at("09:00"), end: at("09:50") }]);
  expect(plan.spread?.[0]?.days).toEqual([
    { date: "2026-12-07", minutes: 50, actionCount: 1, steps: [{ actionId: draft.id, minutes: 50, continued: false }] },
    { date: "2026-12-08", minutes: 10, actionCount: 0, steps: [{ actionId: draft.id, minutes: 10, continued: true }] },
  ]);
  expect(plan.slotContext.days[1]?.free).toEqual([]);
  expect(plan.slotContext.days[1]?.blockMinutes).toBe(50);
});

it("取りかかりの通話で今すぐ始められる案を、約束を過ぎた作業として扱わない", async () => {
  const input = day();
  const plan = await buildDayPlan(input);
  expect(plan.decision.next).toMatchObject({ kind: "start", block: { agreed: false } });
  const { buildCallVariables } = await import("../../src/calls/call-context");
  const call = buildCallVariables({ ...input, ...plan, plan, kind: "nudge",
    memories: [], recentSummaries: [], localMemories: [], taskWeights: [], categories: [] });
  expect(call.proposed_plan).toContain("次は09:00 原稿「本文を書く」（45分）");
  expect(call.opening_line).not.toMatch(/決めてた|過ぎてる/u);
  expect(call.call_goal).not.toContain("合意した時刻");
});
