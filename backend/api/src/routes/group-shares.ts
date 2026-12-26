import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { loadGroupConditions } from "../groups/group-conditions";
import { checkListLimit, groupParam, noStore, validate } from "../groups/group-http";
import { HttpError } from "../http";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const scope = z.enum(["hidden", "overall", "axes"]);
// 使える同意の版は DB の承認済みの表が決める（未承認は 409）。ここでは空と過大な文字列だけを断る。
// 長さは DB の char_length と同じ文字数（コードポイント）で数える。z.string().max は UTF-16 の単位数で数える。
const codePoints = (text: string) => text.match(/./gsu)?.length ?? 0;
const policyVersion = z.string().refine((version) => codePoints(version) >= 1 && codePoints(version) <= 256);

// 本人が active に所属する active なグループごとの範囲（行の無いグループは DB が非公開で返す）。
// consent_current は、共有中の版が取り下げられた・承認し直されたことで、もう一度同意が要るときに false。非公開なら true。
const myShare = z.strictObject({
  group_id: uuid, scope, policy_version: z.string().min(1).nullable(), confirmed_at: timestamp.nullable(), consent_current: z.boolean(),
});
const sharePatch = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("hidden") }),
  z.strictObject({ scope: z.enum(["overall", "axes"]), policy_version: policyVersion }),
]);

export const groupShares = new Hono<AppEnv>()
  .get("/shares", noStore, async (c) => {
    const shares = await c.var.db.rpc("fm_group_my_shares", { p_group_id: null }, z.array(myShare));
    checkListLimit(shares);
    return c.json({ shares });
  })
  .post("/shares/hide-all", noStore, async (c) => {
    await c.var.db.rpc("fm_group_hide_all_shares", {}, z.unknown());
    return c.body(null, 204);
  })
  .get("/:groupId/conditions", noStore, validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    return c.json({ members: await loadGroupConditions(c.var.db, groupId) });
  })
  .get("/:groupId/share", noStore, validate("param", groupParam), async (c) => {
    // 所属していない・停止したグループでは 0 行が返る。
    const [share] = await c.var.db.rpc("fm_group_my_shares", { p_group_id: c.req.valid("param").groupId }, z.array(myShare).max(1));
    if (!share) throw new HttpError(403, "forbidden");
    const { scope: shareScope, policy_version, confirmed_at, consent_current } = share;
    return c.json({ scope: shareScope, policy_version, confirmed_at, consent_current });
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
