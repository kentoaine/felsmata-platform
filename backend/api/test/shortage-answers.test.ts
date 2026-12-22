import { afterEach, expect, it, vi } from "vitest";
import { fakeScheduler } from "./fake-scheduler";
import { fakeNode } from "./fake-task-tree";
import { answer, day, question, readPlan, server } from "./question-api";
import { instant } from "./student-day";
import { taskRow } from "./task-tree-api";

afterEach(() => { vi.unstubAllGlobals(); });

const input = { ...day, future: { through: "2026-12-10", busy: [] } };

function shortage() {
  const state = server();
  state.task.due_at = instant("09:50");
  Object.assign(state.node, { minutes: 55, minutes_source: "table", splittable: true, ai_assist: "prep" });
  return state;
}

it("接続と同意がそろった下準備だけを選べ、確認に残した分が答えどおりになる", async () => {
  const { task, node, profile, grants, effects } = shortage();
  const allowed = async () => (await question(input)).options.some(c => c.id.startsWith("prep-"));
  expect(await allowed()).toBe(false);
  profile.ai_consent_version = "ai-v2";
  profile.ai_consent_at = day.now;
  expect(await allowed()).toBe(false);
  grants.push({ id: crypto.randomUUID() });
  const q = await question(input);
  expect(q).toMatchObject({ topic: "shortage", taskId: task.id, contact: true });
  const prep = q.options.find(c => c.id.startsWith("prep-"));
  if (!prep) throw new Error("下準備を選べない");
  expect(prep.label).toContain("5分");
  expect(prep.outcome).toContain("不足");
  const res = await answer(q, prep.id, input);
  expect(await res.json()).toMatchObject({
    changed: prep.outcome, plan: { decision: { outlooks: [{ remainingMinutes: 5, shortageMinutes: 0 }] } },
  });
  expect((await answer(q, prep.id, input)).status).toBe(200);
  expect(effects).toEqual([{ task: { id: task.id, updated_at: task.updated_at, nodes: [{ id: node.id, prep_requested: true }] } }]);
  expect(node.done_at).toBeNull();
  expect(node.minutes).toBe(55);
});

it("先の締切のための開始指定だけを外して不足を減らし、着信の開始候補も更新する", async () => {
  const { task, node, tasks, effects } = shortage();
  node.minutes = 40;
  const other = taskRow({ title: "棚の整理", load: "light", planned_at: day.now });
  fakeNode(other, "棚を拭く", { minutes: 20, minutes_source: "table" });
  tasks.push(other);
  const before = await readPlan(input);
  const q = before.decision.question;
  const move = q?.options.find(c => c.id.startsWith("move-"));
  if (!q || !move) throw new Error("開始指定の変更を選べない");
  expect(move.label).toContain("棚の整理");
  expect(move.outcome).toContain("不足");
  const scheduler = fakeScheduler();
  const res = await answer(q, move.id, input, scheduler.bindings);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ changed: move.outcome, plan: { decision: { outlooks: [{ taskId: task.id, shortageMinutes: 0 }] } } });
  expect(scheduler.agreed).toEqual([[]]);
  expect(other.planned_at).toBeNull();
  expect(effects).toHaveLength(1);
});

it("相談して日時が決まった選択だけを期限にして、予告した不足の変化と一致させる", async () => {
  const { task, effects } = shortage();
  const q = await question(input);
  const due = q.options.find(c => c.id.startsWith("ask-"));
  if (!due) throw new Error("相談後の日時を選べない");
  expect(due.label).toContain("12月8日9時50分");
  const result = await answer(q, due.id, input);
  const at = "2026-12-08T00:50:00.000Z";
  expect(await result.json()).toMatchObject({
    changed: due.outcome, plan: { decision: { outlooks: [{ dueAt: Date.parse(at), shortageMinutes: 0 }] } },
  });
  expect(due.outcome).toContain("不足");
  expect((await answer(q, due.id, input)).status).toBe(200);
  expect(effects).toHaveLength(1);
  expect(task.due_at).toBe(at);
});

it("断ったら不足が残っていても再度聞かず、期限を勝手に延ばさない", async () => {
  const { task } = shortage();
  const q = await question(input);
  const res = await answer(q, "decline", input);
  expect(await res.json()).toHaveProperty("changed", "計画はそのまま。");
  expect((await readPlan(input)).decision.question).toBeUndefined();
  expect(task.due_at).toBe(instant("09:50"));
});
