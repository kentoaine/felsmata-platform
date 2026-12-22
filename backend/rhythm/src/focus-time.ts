import { ACTION_MINUTES } from "./action-work.js";
import { capacityFor, STEP_MINUTES, type PlacementCapacity } from "./condition-placement.js";
import { MINUTE } from "./time.js";

export const FOCUS_MS = STEP_MINUTES * MINUTE;
export const MAX_FOCUS_MINUTES = ACTION_MINUTES.max;
export const STANDARD_CAPACITY = capacityFor(null, null);

export function breakAfter(count: number, capacity: PlacementCapacity): number {
  return count % capacity.longBreakEvery === 0 ? capacity.longBreakMinutes : capacity.breakMinutes;
}

/** 予定で分かれた短い空きは足し合わせない。最後の休憩は窓の端まで。 */
export function focusSlots<T extends { start: number; end: number }>(
  windows: readonly T[], capacity: PlacementCapacity = STANDARD_CAPACITY, used = 0,
): T[] {
  const slots: T[] = [];
  for (const window of windows) {
    let start = window.start;
    while (start + FOCUS_MS <= window.end && used + slots.length < capacity.maxFocusBlocks) {
      const end = start + FOCUS_MS;
      slots.push({ ...window, start, end });
      start = end + breakAfter(used + slots.length, capacity) * MINUTE;
    }
    if (used + slots.length >= capacity.maxFocusBlocks) break;
  }
  return slots;
}
