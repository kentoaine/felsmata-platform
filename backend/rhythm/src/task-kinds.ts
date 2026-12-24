import type { TaskLoad } from "./task-estimates.js";

export const TASK_KINDS = [
  "report", "lab_report", "problemset", "coursework", "exam", "literature", "slides", "rehearsal", "seminar", "progress",
  "meeting", "youtube", "reel", "social_post", "proposal", "admin", "coordination",
] as const;
export type TaskKind = typeof TASK_KINDS[number];

/** 1つのタスクの見積もりの上限(分)。40時間。 */
export const MAX_TASK_MINUTES = 2400;
const STEP_CHUNK = 25;
const ROUND_TO = 5;
const MAX_TITLE_CHARS = 120;

export interface TaskPhaseSpec {
  key: string; name: string; todo: string; steps: string[];
  fixedMinutes: number; minutesPerUnit: number; skippable: boolean; load: TaskLoad;
}

export interface TaskKindSpec {
  kind: TaskKind; label: string; useWhen: string; unit: string; defaultQuantity: number; maxQuantity: number;
  phases: TaskPhaseSpec[]; sources: { title: string; url: string }[]; hearingQuestions: string[];
}

/** phaseKey は工程の key、類型全体を表す "*"、実績から求めた補正を表す "@actuals" のどれか。 */
export interface PhaseWeight { phaseKey: string; multiplier: number; skip: boolean }

export interface TaskEstimate {
  kind: TaskKind; quantity: number; totalMinutes: number; capped: boolean; load: TaskLoad;
  phases: { key: string; name: string; todo: string; minutes: number; baseMinutes: number; load: TaskLoad; skipped: boolean }[];
}

const LOAD_RANK: Record<TaskLoad, number> = { light: 0, normal: 1, heavy: 2 };

const roundToStep = (minutes: number) => Math.max(ROUND_TO, Math.round(minutes / ROUND_TO) * ROUND_TO);

function multiplierOf(weights: ReadonlyMap<string, PhaseWeight>, key: string): number {
  const multiplier = weights.get(key)?.multiplier;
  return multiplier !== undefined && Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
}

/** 合計が上限を超えたとき、全工程を同じ比で縮めて上限に収める。丸めで増えた分は大きい工程から引き、切り捨てで減った分は大きい工程から5分ずつ戻して、合計を上限にそろえる。 */
function shrinkToLimit(raw: readonly number[], limit: number): number[] {
  const total = raw.reduce((sum, minutes) => sum + minutes, 0);
  const minutes = raw.map(value => (value === 0 ? 0 : Math.max(ROUND_TO, Math.floor(value * limit / total / ROUND_TO) * ROUND_TO)));
  let excess = minutes.reduce((sum, value) => sum + value, 0) - limit;
  while (excess > 0) {
    const largest = minutes.reduce((best, value, index) => (value > (minutes[best] ?? 0) ? index : best), 0);
    const current = minutes[largest] ?? 0;
    if (current <= ROUND_TO) break;
    minutes[largest] = current - ROUND_TO;
    excess -= ROUND_TO;
  }
  const order = minutes.map((value, index) => index).filter(index => (minutes[index] ?? 0) > 0)
    .sort((a, b) => (raw[b] ?? 0) - (raw[a] ?? 0));
  for (let turn = 0; excess <= -ROUND_TO && order.length > 0; turn++) {
    const index = order[turn % order.length] ?? 0;
    minutes[index] = (minutes[index] ?? 0) + ROUND_TO;
    excess += ROUND_TO;
  }
  return minutes;
}

export function estimateTask(
  spec: TaskKindSpec, quantity: number | null, weights: readonly PhaseWeight[], scale = 1,
): TaskEstimate {
  const amount = quantity ?? spec.defaultQuantity;
  if (!Number.isInteger(amount) || amount < 1 || amount > spec.maxQuantity)
    throw new RangeError(`quantity must be an integer from 1 to ${String(spec.maxQuantity)}`);
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("scale must be a positive number");

  const byKey = new Map(weights.map(weight => [weight.phaseKey, weight] as const));
  const overall = multiplierOf(byKey, "*") * multiplierOf(byKey, "@actuals") * scale;
  const rows = spec.phases.map(phase => {
    const base = phase.fixedMinutes + phase.minutesPerUnit * amount;
    const skipped = phase.skippable && byKey.get(phase.key)?.skip === true;
    const weighted = base * multiplierOf(byKey, phase.key) * overall;
    return { phase, baseMinutes: roundToStep(base), skipped, raw: skipped ? 0 : roundToStep(weighted), weighted };
  });

  const total = rows.reduce((sum, row) => sum + row.raw, 0);
  const capped = total > MAX_TASK_MINUTES;
  const minutes = capped ? shrinkToLimit(rows.map(row => (row.skipped ? 0 : row.weighted)), MAX_TASK_MINUTES) : rows.map(row => row.raw);

  const phases = rows.map((row, index) => ({
    key: row.phase.key, name: row.phase.name, todo: row.phase.todo, minutes: minutes[index] ?? 0,
    baseMinutes: row.baseMinutes, load: row.phase.load, skipped: row.skipped,
  }));
  const dominant = phases.reduce<(typeof phases)[number] | undefined>((best, phase) =>
    best === undefined || phase.minutes > best.minutes || (phase.minutes === best.minutes && LOAD_RANK[phase.load] > LOAD_RANK[best.load])
      ? phase : best, undefined);
  return {
    kind: spec.kind, quantity: amount, totalMinutes: phases.reduce((sum, phase) => sum + phase.minutes, 0), capped,
    load: dominant?.load ?? "normal", phases,
  };
}

/** 25分ずつに割る。端数が5・10分のときは最後の25分と合わせて2つに均す(30→15+15、35→20+15)。 */
export function splitPhaseMinutes(minutes: number): number[] {
  const total = Math.round(minutes / ROUND_TO) * ROUND_TO;
  if (total <= 0) return [];
  if (total < STEP_CHUNK) return [total];
  const full = Math.floor(total / STEP_CHUNK);
  const rest = total % STEP_CHUNK;
  if (rest === 0) return Array.from({ length: full }, () => STEP_CHUNK);
  const head = Array.from({ length: full - (rest <= 10 ? 1 : 0) }, () => STEP_CHUNK);
  if (rest > 10) return [...head, rest];
  const merged = STEP_CHUNK + rest;
  const first = Math.ceil(merged / 2 / ROUND_TO) * ROUND_TO;
  return [...head, first, merged - first];
}

const clipTitle = (title: string) => Array.from(title).slice(0, MAX_TITLE_CHARS).join("");

export function planSteps(
  estimate: TaskEstimate,
  done: { byPhase: ReadonlyMap<string, number>; unassigned: number },
  titles?: ReadonlyMap<string, readonly string[]>,
): { phaseKey: string; title: string; minutes: number }[] {
  const remaining = estimate.phases.map(phase => Math.max(0, phase.minutes - (done.byPhase.get(phase.key) ?? 0)));
  let unassigned = Math.max(0, done.unassigned);
  for (const [index, left] of remaining.entries()) {
    const taken = Math.min(unassigned, left);
    remaining[index] = left - taken;
    unassigned -= taken;
  }
  return estimate.phases.flatMap((phase, index) => {
    const chunks = splitPhaseMinutes(remaining[index] ?? 0);
    const given = titles?.get(phase.key) ?? [];
    return chunks.map((minutes, position) => {
      const proposed = given[position]?.trim();
      const title = proposed ? clipTitle(proposed) : clipTitle(`${phase.name}(${String(position + 1)}/${String(chunks.length)})`);
      return { phaseKey: phase.key, title, minutes };
    });
  });
}
