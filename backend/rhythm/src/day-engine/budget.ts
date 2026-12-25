import type { ActionWork } from "../action-work.js";
import { model } from "../capacity/model.js";
import type { FreeWindow } from "../focus-blocks.js";
import { MINUTE } from "../time.js";
import type { DayWindow, EngineInput, Placed } from "./types.js";

export interface Minutes { total: number; cognitive: number; physical: number }

export const duration = (slot: FreeWindow) => (slot.end - slot.start) / MINUTE;
export const spent = (blocks: Placed[]) => blocks.reduce((sum, b) => sum + duration(b), 0);
export const emptyMinutes = (): Minutes => ({ total: 0, cognitive: 0, physical: 0 });

export function limitsFor({ freeMinutes, capacity }: DayWindow, width = 0): Minutes {
  const scaled = (minutes: number, factor: number) => Math.round(minutes * MINUTE * Math.max(0, factor - width)) / MINUTE;
  return {
    total: Math.min(freeMinutes * model.day.availablePercent / 100, scaled(model.day.focus, capacity.time)),
    cognitive: scaled(model.day.heavy, capacity.cognitive),
    physical: scaled(model.day.heavy, capacity.physical),
  };
}

export function addWork(used: Minutes, action: ActionWork, minutes: number, combined: boolean) {
  const { cognitive, physical } = action.demand;
  used.total += minutes;
  if (cognitive === 3 || (combined && physical === 3)) used.cognitive += minutes;
  if (physical === 3 || (combined && cognitive === 3)) used.physical += minutes;
}

export function remainingBudget(input: EngineInput, limits: Minutes, blocks: Placed[], later?: Minutes): Minutes {
  const combined = input.days[0]?.capacity.source === "legacy";
  const used = { total: input.doneMinutesToday, ...input.doneHeavyMinutesToday };
  for (const block of blocks) {
    const action = input.tasks.find(t => t.id === block.taskId)?.actions.find(a => a.id === block.actionId);
    if (action) addWork(used, action, duration(block), combined);
  }
  return {
    total: Math.max(0, limits.total - used.total - (later?.total ?? 0)),
    cognitive: Math.max(0, limits.cognitive - used.cognitive - (later?.cognitive ?? 0)),
    physical: Math.max(0, limits.physical - used.physical - (later?.physical ?? 0)),
  };
}

export function roomForAction(limits: Minutes, { demand }: ActionWork): number {
  return Math.min(limits.total, demand.cognitive === 3 ? limits.cognitive : Infinity,
    demand.physical === 3 ? limits.physical : Infinity);
}
