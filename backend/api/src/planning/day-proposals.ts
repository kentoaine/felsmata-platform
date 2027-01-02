import { planDateFor, verifyDecision, type DayDecision, type Placed } from "@felsmata/rhythm";
import { z } from "zod";
import type { Env } from "../env";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { logDayHarness } from "../upstream-log";
import { runDayHarness } from "./day-harness";
import { checkDayProbabilities, type DayTypesafeEnv } from "./day-typesafe";
import type { DayPlanInput } from "./day-plan";
import { MINUTE, prepareDay } from "./day-projection";
import { placementValues } from "./placements";
import { assembleDay } from "./today";

const id = z.uuid().toLowerCase();
const slot = z.object({
  id: z.string(), taskId: id, actionId: id, start: z.int(), end: z.int(), fixed: z.boolean(),
});
export const expected = z.strictObject({ proposalId: id, version: z.int().positive(), inputVersion: z.hash("sha256") });
export const proposal = expected.extend({
  date: z.iso.date(), timeZone: z.string(), through: z.iso.date(), state: z.enum(["draft", "approved", "withdrawn"]),
  slots: slot.array(), approvedSlots: slot.array(), approvedVersion: z.int().nullable(), withdrawn: id.array(), withdrawnTasks: id.array().default([]),
  remainingMinutes: z.int().nonnegative(),
});
export const change = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("move"), slotId: z.string(), start: z.iso.datetime({ offset: true }) }),
  z.strictObject({ kind: z.literal("shorten"), slotId: z.string(), minutes: z.int().min(1).max(180) }),
  z.strictObject({ kind: z.literal("restore"), slotId: z.string() }),
]);
type Proposal = z.infer<typeof proposal>;
type Change = z.infer<typeof change>;
type Slot = z.infer<typeof slot>;

function slotFor(block: Placed): Slot {
  const { taskId, actionId, start, end, agreed: fixed, part } = block;
  return { id: [actionId, part.index, fixed ? "fixed" : "work"].join("/"), taskId, actionId, start, end, fixed };
}

export function adjustSlots(base: Slot[], current: Slot[], edit: Change, now: number) {
  const original = base.find(s => s.id === edit.slotId);
  const slot = current.find(s => s.id === edit.slotId);
  if (!original || !slot) throw new HttpError(409, "slot_changed");
  if (original.fixed || slot.start <= now) throw new HttpError(409, "protected_slot");
  const start = edit.kind === "move" ? Date.parse(edit.start) : slot.start;
  const duration = edit.kind === "shorten" ? edit.minutes * MINUTE : slot.end - slot.start;
  const next = edit.kind === "restore" ? original : { ...slot, start, end: start + duration };
  if (next.start <= now || (edit.kind === "shorten" && next.end >= slot.end)) throw new HttpError(409, "invalid_adjustment");
  return current.map(s => s.id === slot.id ? next : s).sort((a, b) => a.start - b.start);
}

// 端末の入力は照合値にだけ含め、予定名・健康情報・位置・タスク名を提案に複製しない。
export async function proposalSnapshot(
  input: DayPlanInput, current: Proposal | null,
  operation: { draft: true; mode: Env["DAY_HARNESS_MODE"]; typesafe?: DayTypesafeEnv } | { draft: false; edit?: Change },
) {
  const previous = operation.draft ? null : current;
  const edit = operation.draft ? undefined : operation.edit;
  const now = Date.now();
  // 最初の枠が生成中に過去にならないよう、表示した基準時刻から5分を確保する。
  const anchor = Date.parse(input.now);
  if (planDateFor(input.now, input.timeZone) !== planDateFor(new Date(now).toISOString(), input.timeZone)) {
    throw new HttpError(409, "day_changed");
  }
  input = { ...input, now: new Date(anchor + 5 * MINUTE).toISOString() };
  const today = await assembleDay(input);
  const { engine, today: window, future } = prepareDay(input);
  const { plan, tasks } = today;
  if (plan.date !== planDateFor(new Date(now).toISOString(), input.timeZone)) throw new HttpError(409, "day_changed");
  const versions = tasks.map(t => {
    if (!t.updated_at) throw new HttpError(409, "incomplete_inputs");
    return { id: t.id, updated_at: t.updated_at };
  });
  const base = plan.decision.blocks.map(slotFor);
  const inputVersion = await sha256Hex(JSON.stringify({ engine, versions, base, profile: input.profile,
    answers: [...(input.questions?.answered ?? [])], events: input.events, future: input.future,
  }, (_, value: unknown) => value instanceof Map || value instanceof Set ? [...value] : value));
  if (previous && inputVersion !== previous.inputVersion) throw new HttpError(409, "inputs_changed");
  const selected = previous?.slots ?? base.filter(s => !current?.withdrawn.includes(s.actionId)
    && !current?.withdrawnTasks.includes(s.taskId));
  const slots = edit ? adjustSlots(base, selected, edit, now) : selected;
  const blocks = slots.map(s => {
    const block = plan.decision.blocks.find(b => slotFor(b).id === s.id);
    if (!block || block.taskId !== s.taskId || block.actionId !== s.actionId) throw new HttpError(409, "slot_changed");
    return { ...block, start: s.start, end: s.end };
  });
  const decision: DayDecision = { ...plan.decision, capacity: window.capacity, blocks };
  // 固定枠・保護帯・休憩・分割可否・前後関係は日次計算と同じ検算を通す。
  if (previous && verifyDecision(engine, decision).some(v =>
    v.date === plan.date && v.kind !== "outlook" && v.kind !== "milestone")) throw new HttpError(409, "protected_slot");
  if (slots.some(s => !s.fixed && s.start < now)) throw new HttpError(409, "slot_started");
  const values = placementValues({ ...today, plan: { ...plan, decision } });
  if (values.p_placements.length !== slots.length) throw new HttpError(409, "incomplete_inputs");
  const minutes = (list: Slot[]) => list.reduce((total, s) => total + (s.end - s.start) / MINUTE, 0);
  const remainingMinutes = minutes(base) - minutes(slots);
  // 保護帯と残量を再検査した結果、移動前の場所は引き継がない。
  for (const row of values.p_placements) {
    if (!base.some(s => s.actionId === row.step_id && s.start === Date.parse(row.placed_at))) row.place_kind = undefined;
  }
  for (const row of values.p_outlooks) {
    const updated = minutes(slots.filter(s => s.taskId === row.task_id));
    if (updated !== row.today_minutes) {
      row.today_minutes = updated;
      row.outlook = "unknown";
    }
  }
  if (operation.draft) {
    const trace = runDayHarness(operation.mode, engine, decision);
    if (trace) {
      try {
        const jev = trace.outcome === "verified" && operation.typesafe
          ? await checkDayProbabilities(operation.typesafe, input, engine, decision, !!plan.decision.question)
          : undefined;
        logDayHarness(trace.checks, trace.outcome, jev);
      } catch {
        // 検算ログの失敗で仮案の保存を止めない。
      }
    }
  }
  return {
    inputVersion, versions, slots, remainingMinutes,
    profile: { wake: input.profile.wake_minutes, bedtime: input.profile.bedtime_minutes,
      consentAt: input.profile.ai_consent_at ?? null, consentVersion: input.profile.ai_consent_version ?? null },
    through: future.at(-1)?.date ?? plan.date, timeZone: input.timeZone,
    ...values,
  };
}
