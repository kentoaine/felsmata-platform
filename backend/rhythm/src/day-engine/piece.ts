import type { ActionWork, Demand } from "../action-work.js";
import type { Band } from "./types.js";

export const SMALLEST_PIECE = 10;

export function needOf({ demand: { cognitive, physical } }: ActionWork): Demand {
  return cognitive > physical ? cognitive : physical;
}

export interface PieceRequest {
  remaining: number;
  room: number;
  band: Band;
  short: boolean;
  must: boolean;
  allowStarter: boolean;
  lastChance: boolean;
}

export function firstPieceMinutes(action: ActionWork): number {
  const { minutes } = action;
  const piece = pieceFor(action, { remaining: minutes, room: minutes, band: 3, short: false,
    must: false, allowStarter: false, lastChance: false });
  return piece?.minutes ?? minutes;
}

export function pieceFor(action: ActionWork, request: PieceRequest) {
  const { remaining, room, band, short, must, allowStarter, lastChance } = request;
  const need = needOf(action);
  const starter = band === 0 || need >= band + 2;
  if (starter && (!allowStarter || !(band === 0 ? lastChance : must))) return;
  const stretch = !starter && (need > band || (need === 3 && short));
  const cap = starter ? 10 : stretch ? 25 : action.splittable ? 50 : remaining;
  const first = action.splittable && action.demand.emotional === 3 && remaining === action.minutes;
  let minutes = Math.floor(Math.min(remaining, room, cap, first ? 15 : Infinity));
  if (minutes < remaining) {
    if (!action.splittable) return;
    minutes = Math.min(minutes, remaining - SMALLEST_PIECE);
    if (minutes < SMALLEST_PIECE) return;
  }
  return { minutes, starter, stretch };
}
