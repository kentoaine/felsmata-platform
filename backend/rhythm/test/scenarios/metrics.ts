import type { ActionWork, Placed } from "../../src/index.js";
import { minute } from "../day-engine/fixtures.js";

export interface Allocation {
  date: string;
  windDown: number;
  blocks: Pick<Placed, "actionId" | "start" | "end">[];
}

function byAction(days: Allocation[]) {
  const result = new Map<string, Map<string, number>>();
  for (const { date, blocks } of days) {
    for (const { actionId, start, end } of blocks) {
      const totals = result.get(actionId) ?? new Map<string, number>();
      totals.set(date, (totals.get(date) ?? 0) + (end - start) / minute);
      result.set(actionId, totals);
    }
  }
  return result;
}

export function changedMinutes(previous: Allocation[], current: Allocation[]) {
  const before = byAction(previous), after = byAction(current);
  const dates = new Set([...previous, ...current].map(d => d.date));
  let changed = 0;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id), b = after.get(id);
    let added = 0, removed = 0;
    for (const date of dates) {
      const delta = (b?.get(date) ?? 0) - (a?.get(date) ?? 0);
      if (delta > 0) added += delta;
      else removed -= delta;
    }
    changed += Math.max(added, removed);
  }
  return changed;
}

export function metrics(executed: Allocation[], actions: Pick<ActionWork, "id" | "minutes">[], due: number, changes: number) {
  const remaining = new Map(actions.map(a => [a.id, a.minutes]));
  const daily: number[] = [];
  const cutoff = due - 24 * 60 * minute;
  let buffer = 0, lastDay = 0, completed = 0;
  for (const { windDown, blocks } of executed) {
    let total = 0;
    for (const { actionId, start, end } of blocks) {
      const minutes = (end - start) / minute;
      total += minutes;
      completed += minutes;
      if (end <= due) remaining.set(actionId, (remaining.get(actionId) ?? 0) - minutes);
      buffer += Math.max(0, end - Math.max(start, windDown - 30 * minute)) / minute;
      lastDay += Math.max(0, Math.min(due, end) - Math.max(start, cutoff)) / minute;
    }
    daily.push(total);
  }
  const onTime = [...remaining.values()].every(m => m === 0);
  return { onTime, buffer, peak: Math.max(0, ...daily), share: completed ? lastDay / completed : 0, changes, daily };
}
