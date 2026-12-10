import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupParam, validate } from "../group-http";
import { HttpError } from "../http";

// 他人に見せる段階だけを扱う。点数・回復の軸・実測値は、DB から来ても strictObject が拒んで 502 になる。
const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const scope = z.enum(["hidden", "overall", "axes"]);
const level = z.enum(["good", "steady", "low"]);
const band = z.enum(["high", "mid", "low"]).nullable();
// 使える同意の版は DB の承認済みの表が決める（未承認は 409）。ここでは空と過大な文字列だけを断る。
// 長さは DB の char_length と同じ文字数（コードポイント）で数える。z.string().max は UTF-16 の単位数で数える。
const codePoints = (text: string) => text.match(/./gsu)?.length ?? 0;
const policyVersion = z.string().refine((version) => codePoints(version) >= 1 && codePoints(version) <= 256);

const unshared = { level: z.null(), sleep_band: z.null(), schedule_band: z.null(), updated_at: z.null() };
const conditionRow = z.discriminatedUnion("state", [
  z.strictObject({ user_id: uuid, state: z.literal("hidden"), ...unshared }),
  z.strictObject({ user_id: uuid, state: z.literal("waiting"), ...unshared }),
  // updated_at は本人が直接書ける。読めない時刻の1行で全員の応答を止めないよう、toMember で waiting にする。
  z.strictObject({ user_id: uuid, state: z.literal("shared"), level, sleep_band: band, schedule_band: band, updated_at: z.string() }),
]);
// 本人が active に所属する active なグループごとの範囲（行の無いグループは DB が非公開で返す）。
// consent_current は、共有中の版が取り下げられた・承認し直されたことで、もう一度同意が要るときに false。非公開なら true。
const myShare = z.strictObject({
  group_id: uuid, scope, policy_version: z.string().min(1).nullable(), confirmed_at: timestamp.nullable(), consent_current: z.boolean(),
});
const sharePatch = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("hidden") }),
  z.strictObject({ scope: z.enum(["overall", "axes"]), policy_version: policyVersion }),
]);
// PostgREST の行数の上限（db-max-rows）は Supabase の既定の 1000 を前提にし、1000 行に達したら切れた一覧として 502 にする。
// 上限を 1000 より小さく設定すると切れたことに気づけないので、設定を変えるときはこの値も合わせる。
const listLimit = 1000;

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
    const shares = await c.var.db.rpc("fm_group_my_shares", { p_group_id: null }, z.array(myShare));
    if (shares.length >= listLimit) throw new HttpError(502, "database_error");
    return c.json({ shares });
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
