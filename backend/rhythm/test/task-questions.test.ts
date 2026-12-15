import { describe, expect, it } from "vitest";
import { buildPlan, chooseTaskQuestion, taskQuestionScore, type TaskItem, type TaskQuestion } from "../src/index.js";
import { student } from "./fixtures.js";

const now = "2026-11-02T09:00:00+09:00";
const at = Date.parse(now);
const due = (hours: number) => new Date(at + hours * 3600_000).toISOString();
const gaps = { estimate: false, breakdown: false };
const task: TaskItem = { id: "a", title: "架空の課題", remainingMinutes: 25, planningGaps: gaps };

async function questions(tasks: TaskItem[]) {
  const plan = await buildPlan(student({ now, tasks, sleep: [], events: [] }));
  return plan.questions?.filter(q => q.topic === "task") ?? [];
}

describe("今日の案を変える確認", () => {
  it.each([[-1, 0], [0, 1], [24, 1], [48, 1], [48 + 1 / 3600, 0]])("締切までの時間 %s", async (hours, count) => {
    const found = await questions([{ ...task, dueAt: due(hours), planningGaps: { ...gaps, estimate: true } }]);
    expect(found).toHaveLength(count);
    if (count) expect(found[0]?.gap).toBe("estimate");
  });

  it("量・締切・分解を区別し、完了済みや不足のない作業には聞かない", async () => {
    const found = await questions([task,
      { ...task, id: "b", dueAt: due(1), planningGaps: { ...gaps, missingQuantityFor: "exam" } },
      { ...task, id: "c", dueAt: due(7), planningGaps: { ...gaps, breakdown: true } },
      { ...task, id: "d", dueAt: due(1) }, { ...task, id: "e", remainingMinutes: 0 },
      { ...task, id: "f", planningGaps: undefined },
    ]);
    expect(found.map(q => [q.taskId, q.gap])).toEqual([["a", "deadline"], ["b", "quantity"], ["c", "breakdown"]]);
    expect(found[1]?.question).toContain("講義15回分");
    for (const candidate of found) expect(candidate.question).toMatch(/^[^？]+。[^？]+？$/u);
  });

  const estimate: TaskQuestion = { topic: "task", taskId: "a", gap: "estimate", question: "", dueAt: due(48) };
  it("影響・不確かさ・今日との関連の積を負担で割り、今日と関係のない候補を外す", () => {
    expect(taskQuestionScore(estimate, at, false)).toBe(3 * 3 * 2 / 1);
    expect(taskQuestionScore(estimate, at, true)).toBe(3 * 3 * 3 / 1);
    expect(taskQuestionScore({ ...estimate, dueAt: due(24), gap: "quantity" }, at, false)).toBe(3 * 2 * 3 / 3);
    const later = { ...estimate, dueAt: due(72), gap: "breakdown" } as const;
    expect(taskQuestionScore(later, at, true)).toBe(2 * 3 * 3 / 2);
    expect(chooseTaskQuestion([later], at, new Set())).toBeUndefined();
    expect(chooseTaskQuestion([], at, new Set())).toBeUndefined();
  });

  it("同点は早い締切、タスクID、項目の順で、入力の順序や同じ題名に左右されない", () => {
    const earliest = { ...estimate, taskId: "b", dueAt: due(30) };
    const other = { ...earliest, taskId: "c" };
    const candidates = [estimate, other, earliest];
    expect(chooseTaskQuestion(candidates, at, new Set())).toEqual(earliest);
    expect(chooseTaskQuestion([...candidates].reverse(), at, new Set())).toEqual(earliest);
    expect(chooseTaskQuestion(candidates, at, new Set(["a"]))).toEqual(estimate);
    expect(candidates).toEqual([estimate, other, earliest]);
  });

  it("新しい候補を用意しても配置を変えず、同じ作業の不足が重なってもひとつを選ぶ", async () => {
    const failed = { ...task, planningGaps: { ...gaps, breakdown: true } };
    const found = await questions([failed]);
    expect(chooseTaskQuestion(found, at, new Set(["a"]))?.gap).toBe("breakdown");
    const baseline = await buildPlan(student({ now, tasks: [{ ...task, planningGaps: undefined }] }));
    const plan = await buildPlan(student({ now, tasks: [failed] }));
    expect(plan.slots).toEqual(baseline.slots);
    expect(plan.questions?.filter(q => q.topic !== "task")).toEqual(baseline.questions);
  });
});
