import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { TaskWithTree } from "../../src/models";
import { cases } from "./decomposition-eval-cases";
import { assessActions, gradeDecomposition } from "./decomposition-eval-quality";
import { fakeNode } from "./fake-task-tree";
import { action, modelResult, setup, simple, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const good = { points: 2, reason: "行動1で対象と操作が決まる" };
const marks = { coverage: good, order: good, size: good, specificity: good, context: good };
const report = cases.find(item => item.slug === "vague-report");
if (!report) throw new Error("missing case");

it.each(cases)("$slug の採点に実際の行動・必要工程・送信済みの文脈だけを使う", async item => {
  const row = taskRow({ ...item.task, brief: simple.brief });
  const first = fakeNode(row, "手元の資料から指定された条件を拾う", { minutes: 15, after_ids: [] });
  fakeNode(row, "条件に合う下書きを作る", { minutes: 40, after_ids: [first.id] });
  const state = setup({ rows: [row] });
  const task = await (await state.send("/tasks/" + row.id, "GET")).json<TaskWithTree>();
  const judge = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(modelResult({
    ...marks, coverage: { points: 1, reason: "仕上げが抜けている" }, context: { points: 0, reason: "資料が反映されていない" },
  })));
  const context = { memories: item.related.map(({ body }) => ({ body })), category: item.category };
  expect(await gradeDecomposition(item, task, context, "fixture", judge)).toMatchObject({
    status: "graded", totalMinutes: 55, count: 2, percent: 70,
    points: { coverage: 1, order: 2, size: 2, specificity: 2, context: 0 },
  });
  expect(judge).toHaveBeenCalledOnce();
  const raw = z.string().parse(judge.mock.calls[0]?.[1].body);
  expect(raw).not.toContain(first.id);
  const request = z.object({ messages: z.tuple([z.object({ content: z.string() }), z.object({ content: z.string() })]) }).parse(JSON.parse(raw));
  expect(JSON.parse(request.messages[1].content)).toMatchObject({
    expected: item.expected, context, task: item.task, brief: simple.brief, actions: [{ id: "1", after: [] }, { id: "2", after: ["1"] }],
  });
});

it("文脈を渡していないときは4項目で採点し、採点の出力も一度だけ直せる", async () => {
  const state = setup({ answer: { ...simple, nodes: [action("a", "設問を読む")] } });
  const task = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
  const judge = vi.fn().mockResolvedValueOnce(modelResult({ ...marks, coverage: { points: 3, reason: "" } }))
    .mockResolvedValueOnce(modelResult({ ...marks, context: { points: 0, reason: "対象外" } }));
  expect(await gradeDecomposition(report, task, undefined, "fixture", judge)).toMatchObject({
    status: "graded", percent: 100, points: { context: null },
  });
  expect(judge).toHaveBeenCalledTimes(2);
});

it("全項目が満点の応答でも、循環・分数超過・曖昧な題名の点は付けない", async () => {
  const task = taskRow({ brief: simple.brief });
  const a = fakeNode(task, "調べる", { minutes: 181 });
  const b = fakeNode(task, "設問を読む", { minutes: 5 });
  Object.assign(a, { after: [b.id] });
  expect(assessActions(task).limits).toEqual({ order: false, size: false, specificity: false });
  const judge = vi.fn().mockResolvedValueOnce(modelResult(marks));
  expect(await gradeDecomposition(report, task, { category: "授業" }, "fixture", judge)).toMatchObject({
    status: "graded", percent: 40, points: { coverage: 2, order: 0, size: 0, specificity: 0, context: 2 },
  });
});

it("元の一歩のままの分解失敗は0点にし、採点失敗とは区別する", async () => {
  const task = taskRow({ brief: simple.brief, decompose_failed: true });
  fakeNode(task, task.title, { minutes: 10 });
  const judge = vi.fn(() => Promise.resolve(modelResult({})));
  expect(await gradeDecomposition(report, task, undefined, "fixture", judge)).toEqual({ status: "generation_failed", percent: 0 });
  expect(judge).not.toHaveBeenCalled();
  task.decompose_failed = false;
  expect(await gradeDecomposition(report, task, undefined, "fixture", judge)).toMatchObject({ status: "judge_failed" });
  expect(judge).toHaveBeenCalledTimes(2);
});
