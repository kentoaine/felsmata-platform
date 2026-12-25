import type { ActionWork, Demand } from "../action-work.js";
import { model } from "../capacity/model.js";
import type { FreeWindow } from "../focus-blocks.js";
import { MINUTE } from "../time.js";
import { RUN_MINUTES, SHORT_ACTION, SMALLEST_PIECE } from "./piece.js";
import type { DayWindow, EngineInput, Placed } from "./types.js";

const HOUR = 60 * MINUTE;

function lowestBand(day: DayWindow, block: FreeWindow, short: boolean, tired: number) {
  const { dayStart, windDown, capacity } = day;
  const factors = model.rhythm;
  const intervals = [
    [short ? 2 : 1, short ? factors.short : factors.firstHour],
    [5, 1], [8, short ? factors.short : factors.afternoon], [12, factors.evening],
    [Infinity, capacity.basis.includes("sleep_debt") ? factors.lateDebt : factors.late],
  ] as const;
  const late = windDown - 90 * MINUTE;
  let from = dayStart, factor = block.end > late ? factors.windDown : 1;
  for (const [hour, multiplier] of intervals) {
    const to = Math.min(late, dayStart + hour * HOUR);
    if (from < block.end && block.start < to) factor = Math.min(factor, multiplier);
    from = to;
    if (from >= block.end || from >= late) break;
  }
  const baseline = capacity.source === "legacy" && capacity.missing.includes("sleep") ? model.legacy.unknown : 1;
  const ability = capacity.time / baseline * 3 * factor;
  if (ability < 1) return 0;
  if (ability < 1.8 || (block.start < tired + 90 * MINUTE && tired < block.end)) return 1;
  return ability < 2.6 ? 2 : 3;
}

export function restCheck(input: EngineInput, day: DayWindow) {
  const short = day.capacity.basis.includes("sleep_short");
  const tiredAt = input.ease.tiredAt;
  const tired = day.date === input.date && tiredAt !== undefined && tiredAt <= input.now ? tiredAt : -Infinity;
  const lighterUntil = day.date === input.date ? input.ease.lighterUntil ?? -Infinity : -Infinity;
  const started = new Set<string>();
  let usedStarter = false;
  let priorEnd = -Infinity, run = 0, pause = false;
  let heavyEnd = -Infinity, heavyStretch = false;
  return (block: Placed, action: ActionWork, need: Demand, dueAt: number | null, now: number) => {
    const gap = block.start - priorEnd;
    const consecutive = gap >= 0 && gap < model.day.heavyBreak * MINUTE;
    const band = lowestBand(day, block, short, tired);
    const length = (block.end - block.start) / MINUTE;
    run = (consecutive ? run : 0) + length;
    const tooLong = run > RUN_MINUTES && (action.splittable || length !== run);
    const heavy = need === 3 && heavyEnd <= block.start && block.start < heavyEnd + HOUR
      && (short || heavyStretch || band < 3);
    const duringRest = !block.agreed && block.start < tired + 15 * MINUTE;
    const missing = duringRest || tooLong || (consecutive && pause) || heavy;
    const starter = !band || need >= band + 2;
    const lastChance = dueAt !== null && dueAt <= now + 24 * HOUR && !started.has(action.id)
      && block.start >= day.windDown - 90 * MINUTE;
    const overBand = starter
      ? usedStarter || length > SMALLEST_PIECE || dueAt === null || (!band && !lastChance)
      : (need > band || (short && need === 3)) && length > SHORT_ACTION;
    const tooHeavy = block.start < lighterUntil && (started.has(action.id)
      || (need > 1 && (!action.splittable || length > SMALLEST_PIECE)));
    usedStarter ||= starter;
    started.add(action.id);
    if (need === 1) heavyEnd = -Infinity;
    if (need === 3) {
      heavyEnd = block.end;
      heavyStretch = band < 3;
    }
    priorEnd = block.end;
    pause = band > 0 && need === band + 1;
    return { missing, invalid: block.starter !== starter || overBand || tooHeavy };
  };
}
