import { estimateCapacity, projectCapacity, type Demand, type EngineInput } from "../../src/index.js";
import { action, at, day, input, seededDraw, task, window } from "./fixtures.js";

export function milestoneCase(seed: number, single: boolean) {
  const draw = seededDraw(Math.imul(7919, seed));
  const capacity = estimateCapacity({
    version: 1, sleep: { nights: 14, lastNight: 30 + draw(41), debt: 30 + draw(31), regularity: 60 },
  });
  const days = Array.from({ length: 3 + draw(3) }, (_, i) => day(i, {
    capacity: projectCapacity(capacity, i),
    free: [window(at(9, 0, i), 60 + 10 * draw(23)), window(at(14, 0, i), 60 + 10 * draw(16))],
  }));
  const due = at(17, 0, days.length - 1);
  const tasks = Array.from({ length: single ? 1 : 2 + draw(2) }, (_, i) => {
    const id = "t" + String(i);
    const steps = Array.from({ length: 2 + draw(3) }, (_, j) => {
      const need: Demand = draw(3) === 0 ? 1 : draw(2) ? 2 : 3;
      return { ...action(id, 15 + 5 * draw(23), need, j), goalId: id + "g" + String(j), splittable: !!draw(4) };
    });
    return task(id, due, ...steps);
  });
  const original = input({ now: at(9), days, tasks });
  const earlier = { ...original, tasks: tasks.map((t, i) => i ? t : { ...t, dueAt: at(17, 0, days.length - 2) }) };
  const lower = (v: number) => Math.max(0.45, v - 0.25);
  const reduced = { ...original, days: days.map((d, i) => i === 1 ? {
    ...d, capacity: { ...d.capacity, time: lower(d.capacity.time), cognitive: lower(d.capacity.cognitive), physical: lower(d.capacity.physical) },
  } : d) };
  return { original, earlier, reduced };
}

export function branchedCase(seed: number): EngineInput {
  const draw = seededDraw(Math.imul(seed, 8719));
  const plan: EngineInput = milestoneCase(seed, seed % 2 === 0).original;
  for (const task of plan.tasks) {
    for (const [i, a] of task.actions.entries()) {
      if (!draw(3)) a.demand.emotional = 3;
      a.minutes += draw(5);
      if (seed % 3) {
        const parent = i > 0 && draw(2) ? task.actions[draw(i)] : undefined;
        a.after = parent ? [parent.id] : [];
      }
      if (seed % 5 < 2) a.goalId = task.id + "g" + String(Math.floor(i / 2));
      if (seed % 17 === 0) a.continued = true;
    }
  }
  return plan;
}
