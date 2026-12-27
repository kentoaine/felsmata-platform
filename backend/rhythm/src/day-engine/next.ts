import { model } from "../capacity/model.js";
import { MINUTE } from "../time.js";
import { workFrom } from "./bands.js";
import type { Placement } from "./placement.js";
import type { Next } from "./types.js";

export function nextFor({ input, days, blocks }: Placement): Next {
  const { now } = input;
  const agreed = blocks.find(b => b.agreed && Math.abs(b.start - now) <= 5 * MINUTE);
  if (agreed) return { kind: "start", block: agreed };
  const until = workFrom(input);
  if (until > now) return { kind: "rest", until };
  const first = blocks[0];
  if (first) {
    const declined = input.declined.some(d => d.actionId === first.actionId && d.until > now);
    return { kind: !declined && first.start <= now + 5 * MINUTE ? "start" : "wait", block: first };
  }
  return { kind: now >= days.today.windDown - model.day.windDownBuffer * MINUTE ? "wind_down" : "clear" };
}
