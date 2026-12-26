import { actionMinutes, type ActionWork, type Demand } from "../action-work.js";
import type { Band, PendingAction } from "./types.js";

export const SMALLEST_PIECE = 10;
export const FIRST_EMOTIONAL_MINUTES = 15;
export const SHORT_ACTION = 25;
export const RUN_MINUTES = 50;
const REVIEW_SHARE: Record<Demand, number> = { 1: 1 / 4, 2: 1 / 3, 3: 1 / 2 };

export function minimumPiece(action: ActionWork, remaining = action.minutes) {
  return action.splittable && remaining >= 2 * SMALLEST_PIECE ? SMALLEST_PIECE : remaining;
}

export function needOf({ demand: { cognitive, physical } }: ActionWork): Demand {
  return cognitive > physical ? cognitive : physical;
}

export function reviewWork(action: ActionWork, fixedStart: boolean): ActionWork {
  const keep = fixedStart || action.aiAssist !== "prep" || action.minutesSource === "stated" || action.minutesSource === "observed";
  const minutes = keep ? action.minutes : actionMinutes(Math.ceil(action.minutes * REVIEW_SHARE[needOf(action)]));
  return { ...action, minutes, aiAssist: "none" };
}

type PieceAction = PendingAction & { minutesBeforePreparation?: number };

export function legacyPreparationTrial(action: PendingAction): PieceAction {
  return { ...action, minutes: action.minutes - 1, minutesBeforePreparation: action.minutes };
}

export interface PieceRequest {
  remaining: number;
  room: number;
  band: Band;
  short: boolean;
  must: boolean;
  allowStarter: boolean;
  lastChance: boolean;
  fromEnd?: boolean;
}

export function firstPieceMinutes(action: ActionWork): number {
  const { minutes } = action;
  const piece = pieceFor(action, { remaining: minutes, room: minutes, band: 3, short: false,
    must: false, allowStarter: false, lastChance: false });
  return piece?.minutes ?? minutes;
}

export function pieceFor(action: PieceAction, request: PieceRequest) {
  const { remaining, room, band, short, must, allowStarter, lastChance } = request;
  const need = needOf(action);
  const starter = band === 0 || need >= band + 2;
  if (starter && (!allowStarter || !(band === 0 ? lastChance : must))) return;
  const stretch = !starter && (need > band || (need === 3 && short));
  const cap = starter ? SMALLEST_PIECE : stretch ? SHORT_ACTION : action.splittable ? RUN_MINUTES : remaining;
  const first = !action.continued && remaining === action.minutes && action.demand.emotional === 3
    && action.splittable && (action.minutesBeforePreparation ?? remaining) >= 2 * SMALLEST_PIECE;
  let minutes = Math.floor(Math.min(remaining, room, cap));
  if (first && request.fromEnd) {
    minutes = Math.min(minutes, remaining - SMALLEST_PIECE);
    const left = remaining - minutes;
    if (left > FIRST_EMOTIONAL_MINUTES && left < 2 * SMALLEST_PIECE) minutes = remaining - 2 * SMALLEST_PIECE;
  } else if (first) minutes = Math.min(minutes, FIRST_EMOTIONAL_MINUTES);
  if (minutes < remaining) {
    if (!action.splittable) return;
    minutes = Math.min(minutes, remaining - SMALLEST_PIECE);
    if (minutes < SMALLEST_PIECE) return;
  }
  return { minutes, starter, stretch };
}
