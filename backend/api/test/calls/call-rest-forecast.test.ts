import { afterEach, expect, it, vi } from "vitest";
import type { CallVariables } from "../../src/calls/call-context";
import type { DayPlan } from "../../src/planning/day-plan";
import { fakeScheduler } from "./scheduling/fake-scheduler";
import { request } from "../groups/group-request";
import { day, server } from "../planning/question-api";
import { instant } from "../planning/student-day";
import { fakeNode } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";

afterEach(() => { vi.unstubAllGlobals(); });

const tomorrow = (time: string) => "2026-12-08T" + time + ":00+09:00";
const input = { ...day, future: { calendarChecked: true, through: "2026-12-08", busy: [
  { start: tomorrow("04:00"), end: tomorrow("09:50"), noTaskOnly: true, title: "架空の外出" },
] } };

function setup() {
  const state = server();
  state.task.due_at = tomorrow("10:00");
  state.node.minutes = 25;
  state.node.splittable = true;
  return state;
}

async function start(body: object = input) {
  const { bindings } = fakeScheduler();
  const res = await request("POST", "/v1/calls", { kind: "manual", ...body }, { bindings });
  expect(res.status).toBe(201);
  const call: { decision: DayPlan["decision"]; variables: CallVariables; slotContext: { days: unknown[] } } = await res.json();
  return call;
}

it("休む場合の内訳には明日の実際の配置だけを使い、今日の計画や本人の意思は変えない", async () => {
  const { task, node, effects } = setup();
  const { decision, variables } = await start();
  expect(variables.open_tasks).toContain("今日が始める日");
  expect(variables.call_brief).toContain("今日が始める日");
  expect(variables.open_tasks).toContain("今の案は残り25分を配置済み");
  expect(variables.call_goal).toContain("予定どおりのときは休む場合の不足を使わない");
  expect(variables.open_tasks).toContain("今日の作業をすべて休む場合の試算");
  expect(variables.open_tasks).toContain("残り25分、明日の仮置き10分、余裕を含めると25分不足");
  expect(variables.deadline_risk).not.toContain("分不足");
  expect(decision.blocks.some(b => b.taskId === task.id)).toBe(true);
  expect(variables.next_action).toContain("下書き");
  expect(JSON.stringify(variables)).not.toContain("架空の外出");
  expect(node.done_at).toBeNull();
  expect(effects).toEqual([]);
});

it("進捗を含む残量で比較し、今日の実績をもう一度引かない", async () => {
  const { node } = setup();
  node.minutes = 40;
  node.progress_percent = 50;
  const { variables } = await start();
  expect(variables.open_tasks).toContain("残り20分、明日の仮置き10分、余裕を含めると19分不足");
  expect(variables.open_tasks).not.toContain("始める日");
});

it("先の日からでも間に合う課題は、仮置きと区別して着手日を一つ伝える", async () => {
  setup();
  const { variables } = await start({ ...input, future: { ...input.future, busy: [] } });
  expect(variables.open_tasks.match(/遅くとも12\/8に始める/gu)).toHaveLength(1);
  expect(variables.call_brief).toContain("遅くとも12/8に始める");
});

it("分割不可の一歩に短い空きを充てず、明日が埋まっているときも勝手に予定を動かさない", async () => {
  const { node } = setup();
  node.splittable = false;
  expect((await start()).variables.open_tasks).toContain("残り25分、明日の仮置き0分、余裕を含めると25分不足");
  node.splittable = true;
  const busy = [{ start: tomorrow("04:00"), end: tomorrow("10:00"), noTaskOnly: true }];
  expect((await start({ ...day, future: { ...input.future, busy } })).variables.open_tasks)
    .toContain("残り25分、明日の仮置き0分、余裕を含めると32分不足");
});

it("同じ明日の10分を2件に二重計上しない", async () => {
  const { tasks } = setup();
  const other = taskRow({ title: "ゼミの発表", load: "light", due_at: tomorrow("10:00") });
  fakeNode(other, "図を選ぶ", { minutes: 15, minutes_source: "stated", splittable: true });
  tasks.push(other);
  const { open_tasks } = (await start()).variables;
  expect(open_tasks.match(/明日の仮置き10分/gu)).toHaveLength(1);
  expect(open_tasks.match(/明日の仮置き0分/gu)).toHaveLength(1);
});

it("本人の明日以降の見送りを、今日だけの試算で短くしない", async () => {
  const { node } = setup();
  const { variables } = await start({ ...input, declined: [
    { actionId: node.id, until: tomorrow("10:00") }, { actionId: node.id, until: instant("09:05") },
  ] });
  expect(variables.open_tasks).toContain("明日の仮置き0分、余裕を含めると25分不足");
  expect(variables.open_tasks).not.toContain("配置済み");
});

it("午後も使う試算は午前だけの見込みに転用しない", async () => {
  const { task } = setup();
  task.due_at = tomorrow("18:00");
  const { variables } = await start({ ...day, future: { ...input.future, busy: [
    { start: tomorrow("04:00"), end: tomorrow("13:00"), noTaskOnly: true },
  ] } });
  expect(variables.open_tasks).toContain("明日の仮置き25分、余裕を含めても収まる見込み");
  expect(variables.call_goal).toContain("明日全体の試算を朝だけに転用しない");
});

it("本人が明日の固定開始を選んだ場合に衝突を空きとして数えず、通常の計画には試算を混ぜない", async () => {
  const { task } = setup();
  task.planned_at = tomorrow("08:30");
  expect((await start()).variables.open_tasks).not.toContain("休む場合の試算");
  const plan = await request("POST", "/v1/plan/today", input);
  expect(plan.status).toBe(200);
  expect(await plan.text()).not.toMatch(/ifResting|休む場合の試算/u);
});

it("締切が日付だけなら明日の何時まで使えるかを決めず、通常の仮置きは保つ", async () => {
  const { task } = setup();
  task.due_at = tomorrow("23:59");
  const { variables } = await start({ ...day, future: { ...input.future, busy: [] } });
  expect(variables.open_tasks).not.toContain("休む場合の試算");
  expect(variables.open_tasks).toContain("締切時刻は未確認");
  expect(variables.open_tasks).not.toContain("23:59");
});

it("今日は既に空きがない場合、休む場合も同じ見通しで、仮置きできたことを余裕と混同しない", async () => {
  setup();
  const { variables } = await start({
    ...day, events: [{ start: instant("09:00"), end: tomorrow("04:00"), noTaskOnly: true }],
    future: { ...input.future, busy: [{ start: tomorrow("04:00"), end: tomorrow("09:30"), noTaskOnly: true }] },
  });
  expect(variables.deadline_risk).toContain("12分不足");
  expect(variables.open_tasks).toContain("残り25分、明日の仮置き25分、余裕を含めると12分不足");
  expect(variables.open_tasks).not.toContain("未配置0分");
});

it("明日ぴったり25分だけ取れ、今日の空きで進められるなら、休む場合だけ余裕が不足する", async () => {
  setup();
  const { variables } = await start({
    ...day, future: { ...input.future, busy: [{ start: tomorrow("04:00"), end: tomorrow("09:35"), noTaskOnly: true }] },
  });
  expect(variables.deadline_risk).toBe("なし");
  expect(variables.open_tasks).toContain("今の案は残り25分を配置済み");
  expect(variables.open_tasks).toContain("残り25分、明日の仮置き25分、余裕を含めると15分不足");
  expect(variables.call_goal).not.toContain("未配置はその場合の不足");
  expect(variables.call_goal).toContain("下準備の提案は今回の選択肢にある場合だけ");
});

it("カレンダーの連携がない日や取得の成否を送らない旧版に、休んで間に合うという推測を渡さない", async () => {
  setup();
  for (const calendarChecked of [false, undefined]) {
    const { variables, slotContext } = await start({ ...day, future: { ...input.future, busy: [], calendarChecked } });
    expect(variables.open_tasks).not.toContain("休む場合の試算");
    expect(variables.call_goal).toContain("先の予定は未確認");
    expect(variables.schedule).toContain("未確認");
    if (calendarChecked === false) {
      expect(variables.deadline_risk).toBe("締切までの見通しは未確認");
      expect(slotContext.days).toHaveLength(1);
    }
  }
});

it("予定が未取得のときも本人が登録した生活時間に重ねず、先の配分は仮案として残す", async () => {
  const { task } = setup();
  task.planned_at = tomorrow("09:30");
  const busy = [{ start: tomorrow("04:00"), end: tomorrow("09:30"), noTaskOnly: true }];
  const plan = await request("POST", "/v1/plan/today", {
    ...input, future: { ...input.future, calendarChecked: false, busy },
  });
  expect(plan.status).toBe(200);
  const details: DayPlan = await plan.json();
  expect(details.spread?.[0]).toMatchObject({
    horizonComplete: false, days: [expect.objectContaining({ date: "2026-12-08", minutes: 25 })],
  });
  expect(details.decision.outlooks[0]?.outlook).toBe("unknown");
});

it("連携後に予定ゼロと確認できた日は、未確認の日と区別し、余裕が足りる見込みを伝える", async () => {
  setup();
  const { variables } = await start({ ...day, future: { ...input.future, busy: [] } });
  expect(variables.open_tasks).toContain("残り25分、明日の仮置き25分、余裕を含めても収まる見込み");
  expect(variables.call_goal).not.toContain("先の予定は未確認");
});

it("予定が未取得、締切が先、深夜の日付が不一致、時間が未確認なら明日の分数を出さない", async () => {
  const { task, node } = setup();
  expect((await start(day)).variables.open_tasks).not.toContain("休む場合の試算");
  const early = { ...input, now: tomorrow("01:00") };
  expect((await start(early)).variables.open_tasks).not.toContain("休む場合の試算");
  task.due_at = "2026-12-09T10:00:00+09:00";
  expect((await start({ ...day, future: { ...input.future, through: "2026-12-12", busy: [] } })).variables.open_tasks)
    .not.toContain("休む場合の試算");
  task.due_at = tomorrow("10:00");
  node.minutes = null;
  node.minutes_source = null;
  expect((await start()).variables.open_tasks).not.toContain("休む場合の試算");
  task.due_at = instant("19:00");
  expect((await start()).variables.open_tasks).not.toContain("休む場合の試算");
});
