import { describe, expect, it } from "vitest";
import { allocateDeadlines, capacityFor, FOCUS_MS, focusSlots, nextAction, pendingActions } from "../src/index.js";
import { student } from "./fixtures.js";

const minute = 60_000;
const now = Date.parse("2026-11-02T09:00:00+09:00");
const time = (offset: number) => now + offset * minute;
const window = (start: number, end: number) => ({ start: time(start), end: time(end) });

describe("木から次にやる行動を選ぶ", () => {
  it("兄弟を位置とIDで並べ、完了・退避した枝を除いて深さ優先でたどる", () => {
    const node = (id: string, parent_id: string | null, position = 0, is_action = true) =>
      ({ id, parent_id, position, is_action, done_at: null });
    const nodes = [
      node("later", null, 1), node("goal", null, 0, false), node("b", "goal", 1),
      node("sub", "goal", 0, false), node("z", "sub", 20), node("a", "goal", 1),
      { ...node("done", "sub"), done_at: "2026-11-01" },
      { ...node("past", null, 0, false), archived_at: "2026-11-01" }, node("hidden", "past"),
    ];
    const expected = ["z", "a", "b", "later"];
    expect(pendingActions(nodes).map(n => n.id)).toEqual(expected);
    expect(pendingActions([...nodes].reverse()).map(n => n.id)).toEqual(expected);
    expect(pendingActions([])).toEqual([]);
  });

  const first = { taskId: "a", title: "先頭", start: now, plannedAt: null, dueAt: time(90) };
  const agreed = { taskId: "b", title: "約束", start: time(30), plannedAt: time(30), dueAt: null };
  it("開始の60分後から30分前までで最も近い約束を優先し、同じ木の2個目を飛び越して選ばない", () => {
    const second = { ...agreed, title: "続き", start: time(60) };
    expect(nextAction([first, agreed, second], now)).toBe(agreed);
    const before = { ...agreed, taskId: "c", plannedAt: time(-10) };
    expect(nextAction([first, agreed, before], now)).toBe(before);
    expect(nextAction([first, { ...before, plannedAt: time(-60) }], now)?.taskId).toBe("c");
    for (const offset of [-61, 31]) expect(nextAction([first, { ...agreed, plannedAt: time(offset) }], now)).toBe(first);
  });
  it("約束が遠ければ配置順、同時刻なら締切順で決まり、候補が無ければ選ばない", () => {
    const earlierDue = { ...first, taskId: "b", dueAt: time(35) };
    expect(nextAction([first, { ...earlierDue, start: time(40) }], now)).toBe(first);
    expect(nextAction([first, earlierDue], now)).toBe(earlierDue);
    expect(nextAction<typeof first>([], now)).toBeUndefined();
  });
});

describe("集中枠を数える", () => {
  it("離れた空きは合算せず、ちょうど25分の枠は数える", () => {
    expect(focusSlots([window(0, 24), window(30, 50), window(70, 95)])).toEqual([window(70, 95)]);
    expect(focusSlots([window(0, 54)])).toHaveLength(1);
    expect(focusSlots([window(0, 55)])).toHaveLength(2);
  });
  it.each([["low", 6], ["steady", 10], ["good", 12]] as const)("段階 %s の上限と予約済みの個数を守る", (level, cap) => {
    const policy = capacityFor(level, 60);
    const slots = focusSlots([window(0, 800)], policy, 2);
    expect(slots).toHaveLength(cap - 2);
    expect(slots.every(s => s.end - s.start === FOCUS_MS)).toBe(true);
  });
  it("予約済みの行動を日割りに一度だけ含め、残りを空きと日ごとの上限で割る", () => {
    const day = 24 * 60;
    const range = (d: number, length: number) => ({
      start: new Date(time(day * d)).toISOString(), end: new Date(time(day * d + length)).toISOString(),
    });
    const input = student({
      now: new Date(now).toISOString(), tasks: [{ id: "a", title: "提出", dueAt: range(3, 300).end, remainingActions: 9 }],
      todayCapacity: capacityFor(null, null, {}, { eased: true }), futureCapacity: { ...capacityFor(null, null), maxFocusBlocks: 2 },
      futureAvailability: { knownThrough: range(3, 300).end, intervals: [range(1, 24), range(2, 300), range(3, 300)] },
    });
    const run = () => allocateDeadlines(input, [[now, time(360)]], time(day),
      [{ taskId: "a", ...window(0, 25) }], input.tasks);
    const plan = run();
    expect(plan).toEqual(run());
    expect(plan.allocations[0]).toMatchObject({ todayActions: 4, remainingActions: 9, unplacedActions: 1 });
    expect(plan.allocations[0]?.days.map(d => d.actionCount)).toEqual([4, 2, 2]);
    expect(plan.availableByTask.get("a")).toEqual([4, 2, 2]);
    expect(plan.todayWork).toHaveLength(3);
  });
});
