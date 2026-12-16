import { addDays, localIso, planDayStart, type Block, type FreeWindow, type PlacementCapacity } from "@felsmata/rhythm";
import type { BusyInterval } from "./models";

interface SlotDayInput {
  date: string;
  timeZone: string;
  now: number;
  bedtimeAt: string;
  free: FreeWindow[];
  blocks: Block[];
  events: BusyInterval[];
  capacity: Pick<PlacementCapacity, "maxFocusBlocks" | "blockMinutes" | "breakMinutes">;
}

export function callSlotDay(input: SlotDayInput) {
  const { date, timeZone, bedtimeAt, free, blocks, events, capacity } = input;
  const from = planDayStart(date, timeZone);
  const until = planDayStart(addDays(date, 1), timeZone);
  const interval = ({ start, end }: FreeWindow) => ({ start: localIso(start, timeZone), end: localIso(end, timeZone) });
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
      return start < end ? [interval({ start, end })] : [];
    }),
    focus, busy,
    remainingFocusBlocks: Math.max(0, capacity.maxFocusBlocks - focus.length),
    blockMinutes: capacity.blockMinutes,
    breakMinutes: capacity.breakMinutes,
  };
}

export interface CallSlotContext {
  timeZone: string;
  days: ReturnType<typeof callSlotDay>[];
}
