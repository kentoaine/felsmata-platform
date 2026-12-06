import { expect, it } from "vitest";
import { buildPlan, type RhythmInput } from "../src/index.js";
import { student } from "./fixtures.js";

const at = (time: string) => `2026-11-02T${time}:00+09:00`;
function day(): RhythmInput {
  return student({ now: at("09:00"), events: [],
    tasks: [{ id: "urgent", title: "提出", remainingMinutes: 20, dueAt: at("14:00") }],
    sleep: [{ date: "2026-11-02", start: at("04:00"), end: at("07:00"), asleepMinutes: 180, source: "wearable" }],
    previousWork: [{ taskId: "urgent", start: at("12:00"), end: at("12:20") }],
    futureAvailability: { knownThrough: at("23:59"), intervals: [] },
  });
}

it("chooses the feasible earlier rule schedule when the prior proposal would now lose work to a nap", async () => {
  const plan = await buildPlan(day());
  expect(plan.deadlineAllocations?.[0]).toMatchObject({ taskId: "urgent", unplacedMinutes: 0 });
  expect(plan.slots.map(s => s.chosen)).toEqual(expect.arrayContaining([
    expect.objectContaining({ taskId: "urgent", start: at("09:00") }),
    expect.objectContaining({ choice: "nap", start: at("12:00") }),
  ]));
});

it.each(["nap", "walk"] as const)("keeps the explicit %s and lets one chooser decision trade deadline work for a walk", async (kind) => {
  const input = day();
  input.adjustments = [{ targetId: "rest", kind, action: "move", originalStart: at("12:00"),
    originalEnd: at("12:20"), start: at("13:00"), end: at("13:20") }];
  let calls = 0;
  const plan = await buildPlan(input, { choose({ slots }) {
    calls++;
    return Promise.resolve(slots.flatMap(s => s.candidates.some(c => c.choice === "walk") ? [{ slotId: s.id, choice: "walk" as const }] : []));
  } });
  expect(calls).toBe(1);
  expect(plan.slots.find(s => s.targetId === "rest")?.chosen).toMatchObject({ choice: kind, start: at("13:00") });
  expect(plan.slots.find(s => s.candidates.some(c => c.taskId === "urgent"))).toMatchObject({ chosenBy: "ai", chosen: { choice: "walk" } });
  expect(plan.deadlineAllocations?.[0]?.unplacedMinutes).toBe(20);
});
