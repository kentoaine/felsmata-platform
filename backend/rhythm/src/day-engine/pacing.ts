import type { Demand } from "../action-work.js";
import { model } from "../capacity/model.js";
import type { FreeWindow } from "../focus-blocks.js";
import { MINUTE } from "../time.js";
import { HOUR, type Workday } from "./bands.js";
import { duration } from "./budget.js";
import { RUN_MINUTES } from "./piece.js";
import type { Band, DayDecision, Placed } from "./types.js";

export const BREAK = model.day.heavyBreak * MINUTE;

function run(blocks: Placed[]) {
  let minutes = 0;
  let prior: Placed | undefined;
  for (const block of blocks) {
    if (prior && Math.max(prior.start - block.end, block.start - prior.end) >= BREAK) break;
    minutes += duration(block);
    prior = block;
  }
  return minutes;
}

function exceedsBand(day: Pick<Workday, "bands">, block: Placed) {
  return day.bands.some(b => b.start < block.end && block.start < b.end && b.band < block.need);
}

export function focusBreaks(day: DayDecision, free: FreeWindow[]): FreeWindow[] {
  const breaks: FreeWindow[] = [];
  for (const [i, block] of day.blocks.entries()) {
    if (block.starter || (!exceedsBand(day, block) && run(day.blocks.slice(0, i + 1).reverse()) < RUN_MINUTES)) continue;
    const window = free.find(w => w.start <= block.end && block.end < w.end);
    if (window) breaks.push({ start: block.end, end: Math.min(window.end, block.end + BREAK) });
  }
  return breaks;
}

function heavyNeighbor(blocks: Placed[]) {
  const neighbor = blocks.find(b => b.need !== 2);
  return neighbor?.need === 3 ? neighbor : undefined;
}

export function roomInGap(day: Workday, blocks: Placed[], gap: FreeWindow, need: Demand) {
  const before = blocks.filter(b => b.end <= gap.start).reverse();
  const after = blocks.filter(b => b.start >= gap.end);
  const previous = before[0], next = after[0];
  const beforeMinutes = run(before), afterMinutes = run(after);
  const pause = previous && !previous.starter && exceedsBand(day, previous);
  const priorHeavy = heavyNeighbor(before), nextHeavy = heavyNeighbor(after);
  const separate = (band: Band, block: Placed) => day.short || band < 3 || exceedsBand(day, block);

  return (start: number, band: Band) => {
    const continuing = previous && start < previous.end + BREAK;
    if (continuing && (pause || beforeMinutes >= RUN_MINUTES)) return 0;
    let room = continuing ? RUN_MINUTES - beforeMinutes : Infinity;
    if (next) {
      const withBreak = (next.start - start - BREAK) / MINUTE;
      const stretch = band > 0 && need === band + 1;
      const withoutBreak = RUN_MINUTES - (continuing ? beforeMinutes : 0) - afterMinutes;
      room = Math.min(room, stretch ? withBreak : Math.max(withBreak, withoutBreak));
    }
    if (need === 3) {
      if (priorHeavy && start < priorHeavy.end + HOUR && separate(band, priorHeavy)) return 0;
      if (nextHeavy && separate(band, nextHeavy)) room = Math.min(room, (nextHeavy.start - HOUR - start) / MINUTE);
    }
    return room;
  };
}
