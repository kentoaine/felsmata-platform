import { addDays, STEP_MINUTES, planDayStart, type Block, type FreeWindow } from "@felsmata/rhythm";
import type { BusyInterval } from "../models";
import { localInterval } from "../planning/time-preferences";

interface SlotDayInput {
  date: string;
  timeZone: string;
  now: number;
  bedtimeAt: string;
  free: FreeWindow[];
  blocks: Block[];
  events: BusyInterval[];
  minutes?: number;
  remainingMinutes: number;
  breakMinutes: number;
}

export function callSlotDay(input: SlotDayInput) {
  const { date, timeZone, bedtimeAt, free, blocks, events, minutes = STEP_MINUTES } = input;
  const from = planDayStart(date, timeZone);
  const until = planDayStart(addDays(date, 1), timeZone);
  const interval = (window: FreeWindow) => localInterval(window, timeZone);
  const focus = blocks.filter(block => block.kind === "focus").map(interval);
  const busy = events.flatMap(event => {
    const start = Math.max(from, Date.parse(event.start));
    const end = Math.min(until, Date.parse(event.end));
    return start < end ? [{ ...interval({ start, end }), noTaskOnly: event.noTaskOnly === true }] : [];
  });
  return {
    ...interval({ start: from, end: until }), bedtimeAt,
    free: free.flatMap(window => {
      const start = Math.max(from, input.now, window.start);
      const end = Math.min(until, window.end, Date.parse(bedtimeAt));
      return end - start >= minutes * 60_000 ? [interval({ start, end })] : [];
    }),
    focus, busy,
    remainingFocusBlocks: Math.max(0, Math.floor(input.remainingMinutes / minutes)),
    blockMinutes: minutes,
    breakMinutes: input.breakMinutes,
  };
}

export interface CallSlotContext {
  timeZone: string;
  days: ReturnType<typeof callSlotDay>[];
}
