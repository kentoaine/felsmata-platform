import { describe, expect, it } from "vitest";
import { layoutTimeline } from "../../src/tasks/timelineLayout";
import type { Task } from "../../src/tasks/tasks";

const today = new Date(2027, 0, 1);
const members = [{ id: "a", name: "メンバーA" }, { id: "b", name: "メンバーB" }, { id: "", name: "担当なし" }];
const task: Task = { id: "t", groupId: "g", kind: "team", title: "準備", status: "todo", typeId: "type",
  startAt: "2026-12-27", dueAt: "2026-12-29", createdBy: "a", assigneeIds: ["a", "b"] };

describe("担当別のタイムライン", () => {
  it.each([["day", 14, "2027-01-10"], ["week", 6, "2027-02-01"]] as const)("月曜からの目盛り %s", (scale, count, last) => {
    const { ticks, todayIndex } = layoutTimeline([], [], scale, today);
    expect(ticks).toHaveLength(count);
    expect(ticks[0]?.toISOString().slice(0, 10)).toBe("2026-12-28");
    expect(ticks.at(-1)?.toISOString().slice(0, 10)).toBe(last);
    expect(todayIndex).toBe(4);
  });
  it("期間を表示枠で切り、複数担当に置き、重なる日だけ別の段を使う", () => {
    const { rows } = layoutTimeline([task, { ...task, id: "overlap", startAt: task.dueAt, dueAt: "2026-12-30" },
      { ...task, id: "later", startAt: "2027-01-02", dueAt: "2027-02-28" }], members, "day", today);
    for (const row of rows.slice(0, 2)) {
      expect(row.items.map(item => [item.start, item.end, item.lane])).toEqual([[0, 2, 0], [1, 3, 1], [5, 14, 0]]);
    }
  });
  it("開始日なしは期限の点、期限なしは注記、表示期間外は描かない", () => {
    const point = { ...task, startAt: null, dueAt: "2027-01-10", assigneeIds: [] };
    const undated = { ...task, dueAt: null };
    const { rows, undated: omitted } = layoutTimeline([undated, point, { ...point, dueAt: "2027-02-11" }], members, "day", today);
    expect(rows.flatMap(row => row.items)).toHaveLength(1);
    expect(rows.at(-1)?.items[0]).toMatchObject({ task: point, start: 13, end: 14, point: true });
    expect(omitted).toEqual([undated]);
  });
  it.each([["day", "2027-01-10", "2027-01-11"], ["week", "2027-02-07", "2027-02-08"]] as const)(
    "%s の表示期間と重ならないタスクは担当者数によらず1件ずつ数える", (scale, lastDay, nextDay) => {
      const undated = { ...task, dueAt: null };
      const { rows, outOfRangeCount, undated: omitted } = layoutTimeline([
        { ...task, id: "before", dueAt: "2026-12-27" },
        { ...task, id: "first", dueAt: "2026-12-28" },
        { ...task, id: "last", startAt: lastDay, dueAt: nextDay },
        { ...task, id: "after", startAt: null, dueAt: nextDay },
        undated,
      ], members, scale, today);
      expect(outOfRangeCount).toBe(2);
      expect(omitted).toEqual([undated]);
      expect(rows[0]?.items.map(item => item.task.id)).toEqual(["first", "last"]);
    });
});
