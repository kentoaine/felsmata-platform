import type { ActionWork } from "../action-work.js";
import { gaps, withoutInterval, type Interval } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { ceilTo, MINUTE } from "../time.js";
import { workFrom, type Workday } from "./bands.js";
import { duration } from "./budget.js";
import { cutoff, dueSoon } from "./deadlines.js";
import { BREAK, roomInGap } from "./pacing.js";
import { minimumPiece, needOf, pieceFor, RUN_MINUTES, SHORT_ACTION } from "./piece.js";
import { partKey, type Merit, type Ranking } from "./stability.js";
import type { Band, EngineInput, EngineTask, Placed, Reason } from "./types.js";

const MINUTES_PER_POINT = 60 / 0.05;

export interface Request {
  task: EngineTask;
  action: ActionWork;
  must: boolean;
  budget: number;
  harder: boolean;
  firstFit?: boolean;
  latestFit?: boolean;
  comfortable?: boolean;
  until?: number;
  fixed?: EngineInput["agreed"][number];
  lighterThan?: Placed;
}

interface Choice extends FreeWindow, Merit {
  score: number;
  starter: boolean;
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
  if (day.capacity.missing.includes("sleep")) facts.push({ kind: "unknown_rest" });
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
  if (!request.must || request.fixed || request.firstFit) return Infinity;
  const booked = previous.reduce((sum, b) => sum + duration(b), 0);
  let work = -booked, longest = RUN_MINUTES, bound = until;
  for (const action of request.task.actions) {
    if (!action.splittable && work + action.minutes > 0 && work < request.budget) {
      longest = Math.max(longest, action.minutes);
      if (work > 0) {
        const length = action.minutes * MINUTE;
        let last = -Infinity;
        for (const gap of free) {
          const start = Math.min(gap.end, until) - length;
          if (start >= gap.start) last = start;
        }
        bound = Math.min(bound, last - work * MINUTE);
      }
    }
    work += action.minutes;
  }
  return Math.min(bound, latestWorkStart(free, until, Math.min(request.budget, work), longest));
}

export function latestWorkStart(free: FreeWindow[], until: number, minutes: number, longest: number) {
  let required = minutes * MINUTE;
  for (let i = free.length - 1; i >= 0; i--) {
    const gap = free[i];
    if (!gap || gap.start >= until) continue;
    let end = Math.min(gap.end, until);
    while (end > gap.start) {
      const run = Math.min(end - gap.start, longest * MINUTE);
      if (run >= required) return end - required;
      required -= run;
      end -= run + BREAK;
    }
  }
  return -Infinity;
}

export function freeAtPlace(input: EngineInput, day: Workday, action: ActionWork) {
  return action.place && input.places
    ? input.places.filter(span => span.kind !== action.place).reduce<FreeWindow[]>(withoutInterval, day.free) : day.free;
}

export function selectBlock(input: EngineInput, day: Workday, blocks: Placed[], request: Request, ranking?: Ranking): Placed | undefined {
  const { task, action, fixed, must, budget, harder } = request;
  const need = needOf(action);
  const times = input.times[need];
  const previous = request.latestFit || !blocks.length ? [] : blocks.filter(b => b.taskId === task.id
    && (!action.after || b.actionId === action.id || action.after.includes(b.actionId)));
  const parts = previous.length ? previous.filter(b => b.actionId === action.id) : previous;
  const tie = ranking?.ties?.get(partKey(action.id, parts.length + 1));
  const remaining = action.minutes - parts.reduce((sum, b) => sum + duration(b), 0);
  const minimum = minimumPiece(action, remaining);
  const allowStarter = !blocks.some(b => b.starter);
  const urgent = dueSoon(task, input.now);
  let from = Math.max(previous.at(-1)?.end ?? -Infinity, task.notBefore ?? -Infinity, fixed?.start ?? workFrom(input));
  for (const wait of input.declined) if (wait.actionId === action.id) from = Math.max(from, wait.until);
  const until = Math.min(cutoff(task), request.until ?? Infinity);
  if (remaining <= 0 || budget < minimum || from >= Math.min(until, day.windDown) || (fixed && fixed.start < from)) return;
  const available = freeAtPlace(input, day, action);
  const busy = blocks.map<Interval>(b => [b.start, b.end]);
  const open = busy.length
    ? available.flatMap(w => gaps(busy, w.start, w.end, 0).map(([start, end]) => ({ start, end }))) : available;
  const free = !must && !fixed && times ? times.avoid.reduce(withoutInterval, open) : open;
  const latest = request.latestFit ? Infinity : latestStart(request, free, previous, until);
  const lighterUntil = input.ease.lighterUntil ?? -Infinity;
  const light = parts.length ? 0 : lighterBudget(request);
  const target = must ? Math.min(remaining, budget) : remaining;
  const keepWhole = !fixed && action.minutes <= SHORT_ACTION && budget >= target && input.now >= lighterUntil;
  const preferenceBonus = times?.suits.length || times?.tendencies?.length ? 0.3 : 0;
  let best: Choice | undefined;
  windows: for (const gap of free) {
    const first = fixed?.start ?? ceilTo(Math.max(from, gap.start), 5);
    const last = Math.min(gap.end, until);
    if (first < gap.start || last - first < minimum * MINUTE) continue;
    const gapMinutes = (gap.end - Math.max(input.now, gap.start)) / MINUTE;
    const maxScore = Math.round((1 + (gapMinutes <= SHORT_ACTION ? 0.3 : 0) + preferenceBonus) * MINUTES_PER_POINT);
    const roomAt = blocks.length ? roomInGap(day, blocks, gap, need) : undefined;
    for (let start = first; start + minimum * MINUTE <= last; start += 5 * MINUTE) {
      if (fixed && start !== fixed.start) break;
      if ((best || tie) && start > latest) break;
      if (tie && best && start >= tie.start && start - tie.start >= Math.abs(best.start - tie.start)) break;
      if (!tie && !request.latestFit && best && (!keepWhole || duration(best) === target)
        && best.score >= maxScore - (start - input.now) / MINUTE) break;
      const max = Math.min(budget, remaining, fixed?.minutes ?? Infinity, start < lighterUntil ? light : Infinity);
      if (max <= 0) continue;
      const lastChance = urgent && !previous.length && start >= day.windDown - 90 * MINUTE;
      let band: Band = 3;
      for (const segment of day.bands) {
        if (segment.end <= start) continue;
        if (segment.start >= last || segment.start >= start + max * MINUTE) break;
        if (segment.band < band) band = segment.band;
        const room = Math.min(max, (Math.min(segment.end, last) - start) / MINUTE, roomAt?.(start, band) ?? Infinity);
        const piece = pieceFor(action, {
          remaining, room, band, short: day.short, must, allowStarter, lastChance, fromEnd: request.latestFit,
        });
        if (!piece || (request.comfortable && piece.stretch) || (fixed && !fixed.startOnly && piece.minutes !== fixed.minutes)) continue;
        const end = start + piece.minutes * MINUTE;
        if (end <= segment.start || (fixed && end <= input.now)) continue;
        if (request.latestFit) {
          if (!best || end > best.end || (end === best.end && start < best.start)) {
            best = { start, end, score: 0, points: 0, starter: piece.starter, stretch: piece.stretch, avoided: false };
          }
          continue;
        }
        const avoided = times?.avoid.some(w => w.start < end && start < w.end) ?? false;
        const suits = times?.suits.find(w => w.start <= start && end <= w.end);
        const learned = !suits && !avoided ? times?.tendencies?.filter(w => w.start <= start && end <= w.end) : undefined;
        const weight = learned?.reduce((sum, w) => sum + w.weight, 0) ?? 0;
        const preference = suits ? 1 : Math.max(-1, Math.min(1, weight));
        const fills = gapMinutes <= SHORT_ACTION && piece.minutes >= gapMinutes / 2;
        const fit = piece.starter || piece.stretch ? 0.4 : need === 1 && band === 3 && harder ? 0.8 : 1;
        const points = Math.round((fit + (fills ? 0.3 : 0) + preference * 0.3 - (avoided ? 0.6 : 0)) * MINUTES_PER_POINT);
        if (tie && (points !== tie.points || piece.minutes !== tie.minutes || piece.stretch !== tie.stretch || avoided !== tie.avoided)) continue;
        const score = points - (tie ? Math.abs(start - tie.start) : start - input.now) / MINUTE;
        const completes = keepWhole && piece.minutes === target;
        const bestCompletes = keepWhole && best && duration(best) === target;
        if (bestCompletes && !completes) continue;
        if (!best || (completes && !bestCompletes) || score > best.score
          || (score === best.score && start === best.start && end > best.end)) {
          best = { start, end, score, points, starter: piece.starter, stretch: piece.stretch, avoided, gap: fills ? Math.floor(gapMinutes) : undefined,
            suits: suits ? suits.source ?? "time" : weight > 0 ? learned?.find(w => w.weight > 0)?.source : undefined };
          if (request.firstFit) break windows;
        }
      }
    }
  }
  if (!best) return;
  const block: Placed = {
    actionId: action.id, taskId: task.id, title: action.title, need, start: best.start, end: best.end,
    part: { index: parts.length + 1, more: duration(best) < remaining },
    reasons: reasons(best, day, request, input.now), agreed: !!fixed, starter: best.starter,
  };
  ranking?.choices.set(block, best);
  return block;
}
