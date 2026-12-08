import { STEP_MINUTES } from "@felsmata/rhythm";

export { placeBlocks, type Block, type FreeWindow, type PendingStep } from "@felsmata/rhythm";

/** 見積もりの分数を 25 分以下の一歩に割る。端数は最後の一歩に入れる。 */
export function splitMinutes(totalMinutes: number): number[] {
  const total = Math.max(5, Math.round(totalMinutes));
  const full = Math.floor(total / STEP_MINUTES);
  const rest = total - full * STEP_MINUTES;
  const parts = Array.from({ length: full }, () => STEP_MINUTES);
  if (rest >= 5) parts.push(rest);
  else if (rest > 0 && parts.length === 0) parts.push(5);
  return parts;
}
