import { expect, it } from "vitest";
import { decideDay, type Rest } from "../../src/index.js";
import { at, minute } from "./fixtures.js";
import { student } from "./student.js";

it("朝の目安に端数が出ても、本文前半を25分続けてから別の課題に移る", () => {
  const result = decideDay(student(at(8), "usual"));
  expect(result.blocks.filter(b => b.title === "本文前半")).toMatchObject([
    { start: at(9, 55), end: at(10, 20), part: { index: 1, more: false } },
  ]);
});

it("同じ授業の日に通常・寝不足・記録なしで朝の組み方が変わる", () => {
  const plans = (["usual", "very_short", "unknown"] satisfies Rest[]).map(rest => decideDay(student(at(8), rest)));
  const [usual, short, unknown] = plans;
  expect(usual?.blocks).not.toEqual(short?.blocks);
  expect(unknown?.restKnown).toBe(false);
  expect(unknown?.bands.some(s => s.band === 3)).toBe(false);
  for (const plan of plans) {
    expect(plan.next).toEqual({ kind: "wait", block: plan.blocks[0] });
    expect(plan.blocks.some(b => b.taskId === "A")).toBe(true);
  }
  const heavy = short?.blocks.filter(b => b.need === 3) ?? [];
  for (const [i, b] of heavy.entries()) {
    expect(b.end - b.start).toBeLessThanOrEqual(25 * minute);
    const prior = heavy[i - 1];
    if (prior && b.start < prior.end + 60 * minute) {
      expect(short?.blocks.some(a => a.need === 1 && a.start >= prior.end && a.end <= b.start)).toBe(true);
    }
  }
});

it.each([at(8), at(15, 20), at(21, 30)])("寝不足の日の%dから講義・実験・夕食の余白を守る", now => {
  const result = decideDay(student(now, "very_short"));
  expect(result.blocks.length).toBeGreaterThan(0);
  for (const block of result.blocks) {
    expect(block.start).toBeGreaterThanOrEqual(now);
    for (const [start, end] of [[at(10, 25), at(12, 10)], [at(12, 55), at(14, 40)],
      [at(15, 55), at(18, 10)], [at(18, 55), at(21, 10)]] as const) {
      expect(block.end <= start || block.start >= end).toBe(true);
    }
    expect(block.end).toBeLessThanOrEqual(at(22));
  }
});

it("21時半に翌日締切が6件残っていても寝る準備を動かさず、導入と不足を一緒に返す", () => {
  const result = decideDay(student(at(21, 30), "very_short"));
  expect(result.next).toMatchObject({
    kind: "start", block: { title: "設問を確かめる", start: at(21, 30), end: at(21, 40), starter: true },
  });
  expect(result.outlooks[0]).toMatchObject({ taskId: "A", todayMinutes: 10, shortageMinutes: 23, outlook: "short" });
  expect(result.blocks).toHaveLength(1);
});
