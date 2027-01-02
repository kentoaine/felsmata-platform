import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { dayInput } from "../planning/day-input";
import { change, expected, proposal, proposalSnapshot } from "../planning/day-proposals";
import { loadDay } from "../planning/today";

const id = z.uuid().toLowerCase();
const operation = { operationId: id, day: dayInput, expected };
const actions = {
  draft: z.strictObject({ ...operation, expected: expected.optional() }),
  adjust: z.strictObject({ ...operation, change }),
  approve: z.strictObject(operation),
  withdraw: z.strictObject({ operationId: id, date: z.iso.date(), expected, actionId: id.optional(), taskId: id.optional() })
    .refine(input => !input.actionId || !input.taskId),
};
const read = z.object({ current: proposal.nullable(), replay: proposal.optional(), conflict: z.boolean().optional() });
const saved = z.union([proposal, z.object({ error: z.enum(["proposal_changed", "inputs_changed", "protected_slot"]) })]);

export const dayProposals = new Hono<AppEnv>()
  .get("/proposal", async c => {
    const date = planDateFor(new Date(Date.now()).toISOString(), c.env.TIME_ZONE);
    const { current } = await c.var.db.rpc("fm_read_day_proposal", { p_date: date, p_operation: null, p_hash: null }, read);
    if (!current && c.env.MORNING_DRAFT_ENABLED !== "true") throw new HttpError(404, "not_found");
    c.header("Cache-Control", "no-store");
    return c.json({ current });
  });
for (const [action, schema] of Object.entries(actions)) {
  dayProposals.post("/" + action, zValidator("json", schema, (result, c) => {
    if (!result.success) return c.json({ error: "invalid_input" }, 400);
  }), async c => {
    if (action !== "withdraw" && c.env.MORNING_DRAFT_ENABLED !== "true") throw new HttpError(404, "not_found");
    const body = c.req.valid("json");
    const { db, user } = c.var;
    const date = "day" in body ? planDateFor(body.day.now, c.env.TIME_ZONE) : body.date;
    const args = { p_date: date, p_operation: body.operationId, p_hash: await sha256Hex(JSON.stringify([action, body])) };
    const { current, replay, conflict } = await db.rpc("fm_read_day_proposal", args, read);
    c.header("Cache-Control", "no-store");
    const latest = async () => (await db.rpc("fm_read_day_proposal", {
      p_date: date, p_operation: null, p_hash: null,
    }, read)).current;
    const target = body.expected;
    type Plan = z.infer<typeof proposal>;
    const changed = (error: string, plan: Plan | null) => c.json({
      error, current: plan, changes: {
        proposal: target?.proposalId !== plan?.proposalId || target?.version !== plan?.version,
        inputs: error === "inputs_changed" || target?.inputVersion !== plan?.inputVersion,
      },
    }, 409);

    // 着手の可否だけを同期する。仮案の枠はスケジューラに一切渡さない。
    const starts = async (plan: Plan | null, hold = false) => {
      const approved = plan?.approvedSlots.map(({ taskId, actionId, start }) => ({ taskId, actionId, start })) ?? [];
      // 保存前の保留も取り下げた範囲に限る。承認待ちの間も個別の約束は有効。
      const withdrawing = hold && "date" in body ? body : undefined;
      const step = withdrawing?.actionId && current
        ? [...current.slots, ...current.approvedSlots].find(slot => slot.actionId === withdrawing.actionId) : undefined;
      const withdrawn = {
        all: plan?.state === "withdrawn" || !!(withdrawing && !withdrawing.taskId && !withdrawing.actionId),
        ...(step && { actionTasks: { [step.actionId]: step.taskId } }),
        tasks: [...(plan?.withdrawnTasks ?? []), ...(withdrawing?.taskId ? [withdrawing.taskId] : [])],
        actions: [...(plan?.withdrawn ?? []), ...(withdrawing?.actionId ? [withdrawing.actionId] : [])],
      };
      try {
        await schedulerFor(c.env, user.userId).dayStarts(date, plan?.version ?? 0, body.operationId, hold ? undefined : approved, withdrawn);
      } catch {
        throw new HttpError(503, "day_sync_pending");
      }
    };
    if (replay) {
      // 受領時の結果を返すが、送信可否の復旧には取り下げも含む最新の版を使う。
      await starts(await latest());
      return c.json(replay);
    }
    if (conflict) return changed("proposal_changed", await latest());
    if (current ? current.proposalId !== target?.proposalId || current.version !== target.version
      || current.inputVersion !== target.inputVersion : target !== undefined) {
      return changed("proposal_changed", current);
    }
    if (date !== planDateFor(new Date(Date.now()).toISOString(), c.env.TIME_ZONE)) return changed("day_changed", current);
    const prepare = async () => "day" in body
      ? proposalSnapshot(await loadDay(db, c.env, user.userId, body.day), current, action === "draft"
        ? { draft: true, mode: c.env.DAY_HARNESS_MODE, typesafe: c.env }
        : { draft: false, edit: "change" in body ? body.change : undefined })
      : { actionId: body.actionId, taskId: body.taskId };
    let snapshot;
    try {
      snapshot = await prepare();
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) return changed(error.code, await latest());
      throw error;
    }
    const affectsStarts = !current || action === "approve" || action === "withdraw";
    if (affectsStarts) await starts(current, true);
    const result = await db.rpc("fm_save_day_proposal", {
      ...args, p_action: action, p_expected: target ?? null, p_snapshot: snapshot,
    }, saved);
    if ("error" in result) {
      const plan = await latest();
      if (affectsStarts) await starts(plan);
      return changed(result.error, plan);
    }
    if (affectsStarts) await starts(result);
    return c.json(result);
  });
}
