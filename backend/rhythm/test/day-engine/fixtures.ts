import { addDays, atLocal, legacyCapacity, type ActionWork, type DayWindow, type Demand, type EngineInput } from "../../src/index.js";

export const date = "2026-12-07";
export const timeZone = "Asia/Tokyo";
export const minute = 60_000;
export const at = (hour: number, minutes = 0, offset = 0) => atLocal(date, (24 * offset + hour) * 60 + minutes, timeZone);
export const window = (start: number, minutes: number) => ({ start, end: start + minutes * minute });

export function seededDraw(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  };
}

export function day(offset = 0, values: Partial<DayWindow> = {}): DayWindow {
  const free = values.free ?? [window(at(8, 0, offset), 13 * 60)];
  return {
    date: addDays(date, offset), dayStart: at(7, 30, offset), windDown: at(23, 0, offset), capacity: legacyCapacity({ rest: offset === 0 ? "usual" : "unknown" }),
    free, freeMinutes: free.reduce((sum, slot) => sum + (slot.end - slot.start) / minute, 0), ...values,
  };
}

export function action(taskId: string, minutes = 25, need: Demand = 2, order = 0): ActionWork {
  const id = taskId + String(order);
  return {
    id, taskId, goalId: null, skippable: false, title: id, order, minutes, minutesSource: "stated",
    demand: { cognitive: need, physical: 1, emotional: 1 }, splittable: true, aiAssist: "none", place: null,
  };
}

export function task(id: string, dueAt: number | null, ...actions: ActionWork[]) {
  return { id, dueAt, actions };
}

export function input(values: Partial<EngineInput> = {}): EngineInput {
  return {
    now: at(8), date, timeZone, days: [day()], tasks: [], agreed: [], doneMinutesToday: 0,
    doneHeavyMinutesToday: { cognitive: 0, physical: 0 }, times: {}, declined: [], ease: {}, horizonComplete: true, ...values,
  };
}
