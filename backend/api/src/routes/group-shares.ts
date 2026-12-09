import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupFilter, groupParam, validate } from "../group-http";

// 他人に見せる段階だけを扱う。点数・回復の軸・実測値は、DB から来ても strictObject が拒んで 502 になる。
const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const scope = z.enum(["hidden", "overall", "axes"]);
const level = z.enum(["good", "steady", "low"]);
const band = z.enum(["high", "mid", "low"]).nullable();
// policy_version の中身（同意の文言の版）は未決なので、DB の制約と同じ範囲で受け取った文字列を渡すだけにする。
const policyVersion = z.string().min(1).max(64).regex(/\S/u);

const unshared = { level: z.null(), sleep_band: z.null(), schedule_band: z.null(), updated_at: z.null() };
const conditionRow = z.discriminatedUnion("state", [
  z.strictObject({ user_id: uuid, state: z.literal("hidden"), ...unshared }),
  z.strictObject({ user_id: uuid, state: z.literal("waiting"), ...unshared }),
  z.strictObject({ user_id: uuid, state: z.literal("shared"), level, sleep_band: band, schedule_band: band, updated_at: timestamp }),
]);
const shareRow = z.strictObject({ scope, policy_version: policyVersion.nullable(), confirmed_at: timestamp.nullable() });
const shareColumns = "select=scope,policy_version,confirmed_at";
const hiddenShare: z.infer<typeof shareRow> = { scope: "hidden", policy_version: null, confirmed_at: null };
const sharePatch = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("hidden") }),
  z.strictObject({ scope: z.enum(["overall", "axes"]), policy_version: policyVersion }),
]);

function toMember(row: z.infer<typeof conditionRow>) {
  if (row.state !== "shared") return { user_id: row.user_id, state: row.state };
  const { sleep_band: sleep, schedule_band: schedule } = row;
  // 関数は範囲を返さない。軸の段階が両方とも無いときは、総合だけの共有と同じ形で返す。
  const axes = sleep === null && schedule === null ? null : { sleep, schedule };
  return { user_id: row.user_id, state: row.state, level: row.level, axes, updated_at: row.updated_at };
}

const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

export const groupShares = new Hono<AppEnv>()
  .get("/shares", noStore, async (c) => {
    const query = `select=group_id,scope,policy_version,confirmed_at&user_id=eq.${c.var.user.userId}&order=group_id`;
    return c.json({ shares: await c.var.db.select("fm_group_share_preferences", query, shareRow.extend({ group_id: uuid })) });
  })
  .post("/shares/hide-all", noStore, async (c) => {
    await c.var.db.rpc("fm_group_hide_all_shares", {}, z.unknown());
    return c.body(null, 204);
  })
  .get("/:groupId/conditions", noStore, validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    const rows = await c.var.db.rpc("fm_group_condition_shares", { p_group_id: groupId }, z.array(conditionRow));
    return c.json({ members: rows.map(toMember) });
  })
  .get("/:groupId/share", noStore, validate("param", groupParam), async (c) => {
    const filter = `${groupFilter(c.req.valid("param").groupId)}&user_id=eq.${c.var.user.userId}`;
    const [row] = await c.var.db.select("fm_group_share_preferences", `${shareColumns}&${filter}`, shareRow);
    return c.json(row ?? hiddenShare);
  })
  .patch("/:groupId/share", noStore, validate("param", groupParam), validate("json", sharePatch), async (c) => {
    const patch = c.req.valid("json");
    await c.var.db.rpc("fm_group_set_share", {
      p_group_id: c.req.valid("param").groupId,
      p_scope: patch.scope,
      p_policy_version: patch.scope === "hidden" ? null : patch.policy_version,
    }, z.unknown());
    return c.body(null, 204);
  });
