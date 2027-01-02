import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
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
  withdraw: z.strictObject({ operationId: id, date: z.iso.date(), expected, actionId: id.optional() }),
};
const read = z.object({ current: proposal.nullable(), replay: proposal.optional(), conflict: z.boolean().optional() });
const saved = z.union([proposal, z.object({ error: z.enum(["proposal_changed", "inputs_changed", "protected_slot"]) })]);

export const dayProposals = new Hono<AppEnv>()
  .get("/proposal", async c => {
    if (c.env.MORNING_DRAFT_ENABLED !== "true") throw new HttpError(404, "not_found");
    const date = planDateFor(new Date().toISOString(), c.env.TIME_ZONE);
    const { current } = await c.var.db.rpc("fm_read_day_proposal", { p_date: date, p_operation: null, p_hash: null }, read);
    c.header("Cache-Control", "no-store");
    return c.json({ current });
  });
for (const [action, schema] of Object.entries(actions)) {
  dayProposals.post("/" + action, zValidator("json", schema, (result, c) => {
    if (!result.success) return c.json({ error: "invalid_input" }, 400);
  }), async c => {
    if (c.env.MORNING_DRAFT_ENABLED !== "true") throw new HttpError(404, "not_found");
    const body = c.req.valid("json");
    const { db, user } = c.var;
    const date = "day" in body ? planDateFor(body.day.now, c.env.TIME_ZONE) : body.date;
    const args = { p_date: date, p_operation: body.operationId, p_hash: await sha256Hex(JSON.stringify([action, body])) };
    const { current, replay, conflict } = await db.rpc("fm_read_day_proposal", args, read);
    if (replay) return c.json(replay);
    const target = body.expected;
    if (conflict || (current ? current.proposalId !== target?.proposalId || current.version !== target.version
      || current.inputVersion !== target.inputVersion : target !== undefined)) {
      return c.json({ error: "proposal_changed", current }, 409);
    }
    const snapshot = "day" in body
      ? await proposalSnapshot(await loadDay(db, c.env, user.userId, body.day),
        action === "draft" ? undefined : current ?? undefined, "change" in body ? body.change : undefined, current?.withdrawn)
      : { actionId: body.actionId };
    const result = await db.rpc("fm_save_day_proposal", {
      ...args, p_action: action, p_expected: target ?? null, p_snapshot: snapshot,
    }, saved);
    if ("error" in result) throw new HttpError(409, result.error);
    return c.json(result);
  });
}
