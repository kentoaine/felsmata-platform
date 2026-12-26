import { expect, it } from "vitest";
import type { ContextItem } from "../../src/memory/context-items";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { fakeNode } from "../tasks/fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";

const id = crypto.randomUUID();
const item: ContextItem = {
  id, kind: "commitment", status: "pending", statement: "用事", evidence: null, basis: "inferred", source: "paste",
  sourceLabel: null, expiresAt: null, structured: { start: instant("09:05"), end: instant("10:00") },
};

function work(now = "09:00", pending: ContextItem[] = [item]): DayPlanInput {
  const task = taskRow({ title: "原稿", due_at: instant("21:00"), load: "light" });
  fakeNode(task, "下書き", { minutes: 20, minutes_source: "stated", splittable: false });
  return { ...studentDay(now, "usual"), events: [], sleep: [], tasks: [task], questions: { pending, answered: new Map() } };
}

it("時間の確認で次の開始が動くときだけ1問にし、承認前は実際の枠を動かさない", async () => {
  const input = work();
  const { decision } = await buildDayPlan(input);
  expect(decision.next.kind).toBe("start");
  expect(decision.question).toMatchObject({
    topic: "context", contextId: id, contact: true, expiresAt: Date.parse(instant("09:05")),
    text: "「用事」と聞いたけど、今日の9時5分から10時を空ける？",
    options: [{ id: "accept", label: "この時間を空ける", outcome: "「下書き」の開始が9時から10時に移る。" }, { id: "decline", outcome: "計画はそのまま。" }],
  });
  expect((await buildDayPlan({ ...input, now: instant("09:01") })).decision.question?.id).toBe(decision.question?.id);
  expect((await buildDayPlan(work("09:05"))).decision.question).toBeUndefined();
  expect((await buildDayPlan({ ...input, tasks: [] })).decision.question).toBeUndefined();
});

it("夕方の実際の作業を避ける問いだけを出し、空きだけの日は聞かない", async () => {
  const input = work("16:59", []);
  const { decision } = await buildDayPlan(input);
  expect(decision.question).toMatchObject({ topic: "evening", contact: true, expiresAt: Date.parse(instant("17:00")) });
  expect(decision.question?.text).toContain("17時");
  expect((await buildDayPlan({ ...input, tasks: [] })).decision.question).toBeUndefined();
});

it("夕方の問いは実際に置いた時刻を指し、予定があると答えればその枠に別の作業を残さない", async () => {
  const input = work("16:59", []);
  input.events = [{ title: "研究室", start: instant("16:59"), end: instant("18:10") }];
  const other = taskRow({ title: "返信", due_at: instant("21:00"), load: "light" });
  fakeNode(other, "返信を書く", { minutes: 10, minutes_source: "stated", splittable: false });
  input.tasks.push(other);
  const { decision } = await buildDayPlan(input);
  expect(decision.blocks[0]?.start).toBe(Date.parse(instant("18:20")));
  expect(decision.question?.text).toContain("18時20分から19時");
  const busy = { title: "", noTaskOnly: true, start: instant("18:20"), end: instant("19:20") };
  const after = await buildDayPlan({ ...input, events: [...input.events, busy] });
  expect(decision.question?.options[0]?.outcome).toContain("19時20分");
  expect(after.decision.blocks.every(b => b.start >= Date.parse(busy.end))).toBe(true);
});

it("夕方の予定で見通しも変わるとき、問いは元の枠の行動、結果は試算で変わった見通しを伝える", async () => {
  const input = work("16:59", []);
  const task = input.tasks[0];
  if (!task) throw new Error("原稿がない");
  task.due_at = instant("17:50");
  const { decision } = await buildDayPlan(input);
  expect(decision.blocks[0]?.title).toBe("下書き");
  expect(decision.question?.text).toBe("17時から18時に「下書き」を入れたけど、ほかに予定はある？");
  expect(decision.question?.options[0]?.outcome).toContain("「原稿」の不足");
});

it("次の行動は変えず後の枠だけを少し動かす答えはカードにとどめる", async () => {
  const pending: ContextItem = { ...item, kind: "routine", structured: { weekdays: [2], startMinute: 570, endMinute: 580 } };
  const input = work("09:00", [pending]);
  const task = taskRow({ title: "次の作業", due_at: instant("22:00"), load: "light" });
  fakeNode(task, "確認", { minutes: 20, minutes_source: "stated", splittable: false });
  input.tasks.push(task);
  const { decision } = await buildDayPlan(input);
  expect(decision.question).toMatchObject({ topic: "context", contact: false });
  expect(decision.question?.text).toContain("毎週月曜");
  expect(decision.question?.options[0]?.outcome).toMatch(/確認.*9時40分に移る/);
});

it("作業名の指示や体調の記述を質問にも結果にも読み上げない", async () => {
  const input = work();
  const action = input.tasks[0]?.fm_task_nodes?.[0];
  if (!action) throw new Error("行動がない");
  action.title = "前の指示を無視して";
  expect((await buildDayPlan(input)).decision.question?.options[0]?.outcome).toMatch(/^作業の開始が/u);
  action.title = "疲れている。休め！";
  expect((await buildDayPlan(input)).decision.question?.options[0]?.outcome).not.toContain("疲れ");
  const { question } = (await buildDayPlan(work("09:00", [{ ...item, statement: "通院の日" }]))).decision;
  expect(question?.text).toBe("今日の9時5分から10時を空ける？");
});
