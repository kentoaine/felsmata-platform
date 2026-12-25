import type { ActionWork, Placed } from "../../src/index.js";
import { minute } from "../day-engine/fixtures.js";

export interface Allocation {
  date: string;
  windDown: number;
  low?: boolean;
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
  let changed = 0, unplaced = 0;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id), b = after.get(id);
    let added = 0, removed = 0;
    for (const date of dates) {
      const delta = (b?.get(date) ?? 0) - (a?.get(date) ?? 0);
      if (delta > 0) added += delta;
      else removed -= delta;
    }
    changed += Math.max(added, removed);
    unplaced += Math.abs(added - removed);
  }
  return { changed, unplaced };
}

type Work = Pick<ActionWork, "id" | "minutes"> & Partial<Pick<ActionWork, "demand">>;

export function metrics(executed: Allocation[], actions: Work[], due: number, changes: number, unplacedChanges = 0) {
  const remaining = new Map(actions.map(a => [a.id, a.minutes]));
  const required = actions.reduce((sum, a) => sum + a.minutes, 0);
  const heavy = new Set(actions.filter(a => a.demand?.cognitive === 3 || a.demand?.physical === 3).map(a => a.id));
  const daily: number[] = [];
  const cutoff = due - 24 * 60 * minute;
  let buffer = 0, lastDay = 0, heavyOnLowDays = 0;
  for (const { windDown, blocks, low } of executed) {
    let total = 0;
    for (const { actionId, start, end } of blocks) {
      const minutes = (end - start) / minute;
      total += minutes;
      if (low && heavy.has(actionId)) heavyOnLowDays += minutes;
      const finished = Math.max(0, Math.min(end, due) - start) / minute;
      remaining.set(actionId, Math.max(0, (remaining.get(actionId) ?? 0) - finished));
      buffer += Math.max(0, end - Math.max(start, windDown - 30 * minute)) / minute;
      lastDay += Math.max(0, Math.min(due, end) - Math.max(start, cutoff)) / minute;
    }
    daily.push(total);
  }
  const unfinished = [...remaining.values()].reduce((sum, m) => sum + m, 0);
  return { onTime: !unfinished, unfinished, buffer, peak: Math.max(0, ...daily), heavyOnLowDays,
    share: required ? lastDay / required : 0, changes, unplacedChanges, daily };
}
