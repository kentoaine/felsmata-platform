import type { ActionWork } from "../action-work.js";
import { withoutInterval } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { ceilTo, MINUTE } from "../time.js";
import { workFrom, type Workday } from "./bands.js";
import { cutoff, dueSoon, duration } from "./deadlines.js";
import { roomInGap } from "./pacing.js";
import { needOf, pieceFor } from "./piece.js";
import type { Band, EngineInput, EngineTask, Placed, Reason } from "./types.js";

const MINUTES_PER_POINT = 60 / 0.05;

export interface Request {
  task: EngineTask;
  action: ActionWork;
  must: boolean;
  budget: number;
  harder: boolean;
  comfortable?: boolean;
  until?: number;
  fixed?: EngineInput["agreed"][number];
  lighterThan?: Placed;
}

interface Choice extends FreeWindow {
  score: number;
  starter: boolean;
  avoided: boolean;
  suits?: "time" | "place";
  gap?: number;
}

function reasons(choice: Choice, day: Workday, request: Request, now: number): Reason[] {
  const { task, must, fixed } = request;
  const facts: Reason[] = [];
  if (fixed) facts.push({ kind: "agreed" });
  if (choice.avoided) facts.push({ kind: "over_avoid" });
  if (choice.starter) facts.push({ kind: "starter" });
  if (must) facts.push({ kind: "must_today" });
  if (choice.gap) facts.push({ kind: "fits_gap", minutes: choice.gap });
  if (choice.suits) facts.push({ kind: choice.suits === "place" ? "suits_place" : "suits_time" });
  if (task.dueAt !== null && dueSoon(task, now)) facts.push({ kind: "due_soon", dueAt: task.dueAt });
  if (day.short) facts.push({ kind: "short_rest" });
  if (day.rest === "unknown") facts.push({ kind: "unknown_rest" });
  return facts.slice(0, 2);
}

function lighterBudget(request: Request) {
  const { action, lighterThan } = request;
  const need = needOf(action);
  if (need === 1) return Infinity;
  const limit = action.splittable ? 10 : 0;
  if (!lighterThan || need < lighterThan.need) return limit;
  return need > lighterThan.need ? 0 : Math.min(limit, duration(lighterThan) - 1);
}

function latestStart(request: Request, free: FreeWindow[], previous: Placed[], until: number) {
  if (!request.must || request.fixed) return Infinity;
  const work = request.task.actions.reduce((sum, a) => sum + a.minutes, 0);
  const booked = previous.reduce((sum, b) => sum + duration(b), 0);
  let required = Math.min(request.budget, work - booked) * MINUTE;
  for (let i = free.length - 1; i >= 0; i--) {
    const gap = free[i];
    if (!gap || gap.start >= until) continue;
    const end = Math.min(gap.end, until);
    if (end - gap.start >= required) return end - required;
    required -= end - gap.start;
  }
  return -Infinity;
}

export function selectBlock(input: EngineInput, day: Workday, blocks: Placed[], request: Request): Placed | undefined {
  const { task, action, fixed, must, budget, harder } = request;
  const need = needOf(action);
  const times = input.times[need];
  const previous = blocks.filter(b => b.taskId === task.id);
  const parts = previous.filter(b => b.actionId === action.id);
  const remaining = action.minutes - parts.reduce((sum, b) => sum + duration(b), 0);
  const allowStarter = !blocks.some(b => b.starter);
  const urgent = dueSoon(task, input.now);
  const declined = input.declined.filter(d => d.actionId === action.id);
  const from = Math.max(previous.at(-1)?.end ?? -Infinity, task.notBefore ?? -Infinity,
    ...declined.map(d => d.until), fixed?.start ?? workFrom(input));
  const until = Math.min(cutoff(task), request.until ?? Infinity);
  if (remaining <= 0 || budget <= 0 || from >= until || (fixed && fixed.start < from)) return;
  const available = action.place && input.places
    ? input.places.filter(span => span.kind !== action.place).reduce<FreeWindow[]>(withoutInterval, day.free) : day.free;
  const open = blocks.reduce((windows, block) => withoutInterval(windows, block), available);
  const free = !must && !fixed && times ? times.avoid.reduce(withoutInterval, open) : open;
  const latest = latestStart(request, free, previous, until);
  const lighterUntil = input.ease.lighterUntil ?? -Infinity;
  const light = parts.length ? 0 : lighterBudget(request);
  let best: Choice | undefined;
  for (const gap of free) {
    const first = fixed?.start ?? ceilTo(Math.max(from, gap.start), 5);
    const last = Math.min(gap.end, until);
    if (first < gap.start || first >= last) continue;
    const gapMinutes = (gap.end - Math.max(input.now, gap.start)) / MINUTE;
    const roomAt = roomInGap(day, blocks, gap, need);
    for (let start = first; start < last; start += 5 * MINUTE) {
      if (fixed && start !== fixed.start) break;
      if (best && best.start <= latest && start > latest) break;
      const max = Math.min(budget, remaining, fixed?.minutes ?? Infinity, start < lighterUntil ? light : Infinity);
      if (max <= 0) continue;
      const lastChance = urgent && !previous.length && start >= day.windDown - 90 * MINUTE;
      let band: Band = 3;
      for (const segment of day.bands) {
        if (segment.end <= start) continue;
        if (segment.start >= last || segment.start >= start + max * MINUTE) break;
        if (segment.band < band) band = segment.band;
        const room = Math.min(max, (Math.min(segment.end, last) - start) / MINUTE, roomAt(start, band));
        const piece = pieceFor(action, { remaining, room, band, short: day.short, must, allowStarter, lastChance });
        if (!piece || (request.comfortable && piece.stretch) || (fixed && !fixed.startOnly && piece.minutes !== fixed.minutes)) continue;
        const end = start + piece.minutes * MINUTE;
        if (end <= segment.start || (fixed && end <= input.now)) continue;
        const avoided = times?.avoid.some(w => w.start < end && start < w.end) ?? false;
        const suits = times?.suits.find(w => w.start <= start && end <= w.end);
        const learned = !suits && !avoided ? times?.tendencies?.filter(w => w.start <= start && end <= w.end) : undefined;
        const weight = learned?.reduce((sum, w) => sum + w.weight, 0) ?? 0;
        const preference = suits ? 1 : Math.max(-1, Math.min(1, weight));
        const fills = gapMinutes <= 25 && piece.minutes >= gapMinutes / 2;
        const fit = piece.starter || piece.stretch ? 0.4 : need === 1 && band === 3 && harder ? 0.8 : 1;
        const points = fit + (fills ? 0.3 : 0) + preference * 0.3 - (avoided ? 0.6 : 0);
        const score = Math.round(points * MINUTES_PER_POINT) - (start - input.now) / MINUTE;
        if (!best || score > best.score || (score === best.score && start === best.start && end > best.end)) {
          best = { start, end, score, starter: piece.starter, avoided, gap: fills ? Math.floor(gapMinutes) : undefined,
            suits: suits ? suits.source ?? "time" : weight > 0 ? learned?.find(w => w.weight > 0)?.source : undefined };
        }
      }
    }
  }
  if (!best) return;
  return {
    actionId: action.id, taskId: task.id, title: action.title, need, start: best.start, end: best.end,
    part: { index: parts.length + 1, more: duration(best) < remaining },
    reasons: reasons(best, day, request, input.now), agreed: !!fixed, starter: best.starter,
  };
}
