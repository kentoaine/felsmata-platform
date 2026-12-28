import { duration } from "./budget.js";
import type { DayDecision, Placed, Projection, TentativeStart } from "./types.js";

export interface Merit { points: number; stretch: boolean; avoided: boolean }
interface Tie extends Merit { start: number; minutes: number }

export interface Ranking {
  choices: WeakMap<Placed, Merit>;
  ties?: ReadonlyMap<string, Tie>;
}

export interface StartDelay { original: Projection; notBefore: number }

export function unchangedRemainder({ original, notBefore }: StartDelay) {
  const differences = new Map<string, number>();
  let conflict = false;
  function apply(blocks: Placed[], sign: number) {
    for (const block of blocks) {
      const delta = (differences.get(block.actionId) ?? 0) + sign * duration(block);
      if (delta) differences.set(block.actionId, delta);
      else differences.delete(block.actionId);
    }
  }
  return (index: number, previous: DayDecision, start: number) => {
    const prior = index === 0 ? original.decision : original.futureDecisions[index - 1];
    if (!prior || prior.conflicts.length || previous.conflicts.length) conflict = true;
    if (conflict || !prior) return;
    apply(prior.blocks, 1);
    apply(previous.blocks, -1);
    if (start >= notBefore && differences.size === 0) return original.futureDecisions.slice(index);
  };
}

export function partKey(actionId: string, index: number) {
  return actionId + "/" + String(index);
}

function byPart(blocks: Placed[]) {
  return new Map(blocks.map(b => [partKey(b.actionId, b.part.index), b]));
}

export function movement(previous: TentativeStart[], blocks: Placed[]) {
  const current = byPart(blocks);
  let count = 0, distance = 0;
  for (const { actionId, partIndex, start } of previous) {
    const block = current.get(partKey(actionId, partIndex));
    if (block?.start === start) continue;
    count++;
    if (block) distance += Math.abs(block.start - start);
  }
  return { count, distance };
}

export function preferStable(previous: TentativeStart[], blocks: Placed[], { choices }: Ranking, retry: (ranking: Ranking) => Placed[]) {
  const original = byPart(blocks);
  const ties = new Map<string, Tie>();
  let changed = false;
  for (const { actionId, partIndex, start } of previous) {
    const key = partKey(actionId, partIndex);
    const block = original.get(key);
    if (!block || block.agreed) continue;
    const merit = choices.get(block);
    if (!merit) continue;
    ties.set(key, { ...merit, start, minutes: duration(block) });
    if (block.start !== start) changed = true;
  }
  if (!changed) return blocks;
  const candidate = retry({ choices, ties });
  if (candidate.length !== blocks.length) return blocks;
  for (const block of candidate) {
    const before = original.get(partKey(block.actionId, block.part.index));
    if (!before || duration(block) !== duration(before) || block.starter !== before.starter || block.agreed !== before.agreed) return blocks;
    const prior = choices.get(before), next = choices.get(block);
    if (prior?.points !== next?.points || prior?.stretch !== next?.stretch || prior?.avoided !== next?.avoided
      || ((block.agreed || !prior) && block.start !== before.start)) return blocks;
  }
  const a = movement(previous, blocks), b = movement(previous, candidate);
  return b.count < a.count || (b.count === a.count && b.distance < a.distance) ? candidate : blocks;
}
