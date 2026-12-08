import { capacityFor } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { placeBlocks, splitMinutes, type PendingStep } from "../src/pomodoro";

const MINUTE = 60_000;
const now = Date.parse("2026-12-07T09:00:00+09:00");
const noon = Date.parse("2026-12-07T12:00:00+09:00");

function step(overrides: Partial<PendingStep> = {}): PendingStep {
  return {
    taskId: "t1", stepId: "s1", taskTitle: "レポート", stepTitle: "資料に目を通す", minutes: 25,
    load: "normal", dueAt: null, todayBudgetMinutes: 100, ...overrides,
  };
}

describe("splitMinutes", () => {
  it("25分以下の一歩に割り、端数は最後に入れる", () => {
    expect(splitMinutes(25)).toEqual([25]);
    expect(splitMinutes(60)).toEqual([25, 25, 10]);
    expect(splitMinutes(10)).toEqual([10]);
    expect(splitMinutes(52)).toEqual([25, 25]);
  });
});

describe("placeBlocks", () => {
  const window = { start: now, end: now + 120 * MINUTE };

  it("ふだんの日は 25分の集中と 5分の休憩を並べる", () => {
    const { blocks } = placeBlocks({
      now, noon, capacity: capacityFor("steady", 60), windows: [window],
      steps: [step(), step({ stepId: "s2", stepTitle: "構成を書く" })],
    });
    expect(blocks.map((block) => [block.kind, (block.end - block.start) / MINUTE])).toEqual([
      ["focus", 25], ["break", 5], ["focus", 25], ["break", 5],
    ]);
    expect(blocks[2]?.start).toBe(now + 30 * MINUTE);
  });

  it("余裕が少ない日は休憩を長くし、軽い作業を先にして、重い作業を後半に置く", () => {
    const { blocks } = placeBlocks({
      now, noon, capacity: capacityFor("low", 35), windows: [window],
      steps: [
        step({ taskId: "heavy", stepId: "h", stepTitle: "考察を書く", load: "heavy" }),
        step({ taskId: "normal", stepId: "n", stepTitle: "図を作る" }),
        step({ taskId: "light", stepId: "l", stepTitle: "提出する", load: "light" }),
      ],
    });
    const focus = blocks.filter((block) => block.kind === "focus");
    expect(focus.map((block) => block.stepId)).toEqual(["l", "n", "h"]);
    expect((blocks[1]?.end ?? 0) - (blocks[1]?.start ?? 0)).toBe(10 * MINUTE);
  });

  it("締切が 48 時間以内なら、余裕が少ない日でも重い作業を外さない", () => {
    const { blocks } = placeBlocks({
      now, noon, capacity: capacityFor("low", 35), windows: [window],
      steps: [step({ stepId: "h", load: "heavy", dueAt: now + 20 * 60 * MINUTE })],
    });
    expect(blocks[0]?.stepId).toBe("h");
  });

  it("今日の持ち分を超えて同じタスクを置かない", () => {
    const { blocks } = placeBlocks({
      now, noon, capacity: capacityFor("good", 85), windows: [window],
      steps: [1, 2, 3].map((n) => step({ stepId: `s${String(n)}`, todayBudgetMinutes: 50 })),
    });
    expect(blocks.filter((block) => block.kind === "focus")).toHaveLength(2);
  });

  it("過ぎた時刻には置かず、窓に収まらない一歩は置かない", () => {
    const { blocks } = placeBlocks({
      now, noon, capacity: capacityFor("steady", 60),
      windows: [{ start: now - 60 * MINUTE, end: now + 20 * MINUTE }, { start: now + 60 * MINUTE, end: now + 90 * MINUTE }],
      steps: [step()],
    });
    expect(blocks[0]?.start).toBe(now + 60 * MINUTE);
  });
});
