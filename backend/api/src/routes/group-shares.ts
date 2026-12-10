import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupFilter, groupParam, validate } from "../group-http";
import { HttpError } from "../http";

// 他人に見せる段階だけを扱う。点数・回復の軸・実測値は、DB から来ても strictObject が拒んで 502 になる。
const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const scope = z.enum(["hidden", "overall", "axes"]);
const level = z.enum(["good", "steady", "low"]);
const band = z.enum(["high", "mid", "low"]).nullable();
// 使える同意の版は DB の承認済みの表が決める（未承認は 409）。ここでは空と過大な文字列だけを断る。
const policyVersion = z.string().min(1).max(256);

const unshared = { level: z.null(), sleep_band: z.null(), schedule_band: z.null(), updated_at: z.null() };
const conditionRow = z.discriminatedUnion("state", [
  z.strictObject({ user_id: uuid, state: z.literal("hidden"), ...unshared }),
  z.strictObject({ user_id: uuid, state: z.literal("waiting"), ...unshared }),
  // updated_at は本人が直接書ける。読めない時刻の1行で全員の応答を止めないよう、toMember で waiting にする。
  z.strictObject({ user_id: uuid, state: z.literal("shared"), level, sleep_band: band, schedule_band: band, updated_at: z.string() }),
]);
const shareRow = z.strictObject({ scope, policy_version: z.string().min(1).nullable(), confirmed_at: timestamp.nullable() });
const shareColumns = "scope,policy_version,confirmed_at";
const hiddenShare: z.infer<typeof shareRow> = { scope: "hidden", policy_version: null, confirmed_at: null };
const sharePatch = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("hidden") }),
  z.strictObject({ scope: z.enum(["overall", "axes"]), policy_version: policyVersion }),
]);
const membership = z.object({ group_id: uuid });

function toMember(row: z.infer<typeof conditionRow>) {
  if (row.state !== "shared") return { user_id: row.user_id, state: row.state };
  if (!timestamp.safeParse(row.updated_at).success) return { user_id: row.user_id, state: "waiting" as const };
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
    const own = `user_id=eq.${c.var.user.userId}`;
    const [groups, rows] = await Promise.all([
      c.var.db.select("fm_group_memberships", `select=group_id&${own}&status=eq.active&order=group_id`, membership),
      c.var.db.select("fm_group_share_preferences", `select=group_id,${shareColumns}&${own}`, shareRow.extend({ group_id: uuid })),
    ]);
    const shares = new Map(rows.map(({ group_id, ...share }) => [group_id, share]));
    return c.json({ shares: groups.map(({ group_id }) => ({ group_id, ...(shares.get(group_id) ?? hiddenShare) })) });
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
    const [groups, [row]] = await Promise.all([
      c.var.db.select("fm_group_memberships", `select=group_id&${filter}&status=eq.active`, membership),
      c.var.db.select("fm_group_share_preferences", `select=${shareColumns}&${filter}`, shareRow),
    ]);
    if (groups.length === 0) throw new HttpError(403, "forbidden");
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
