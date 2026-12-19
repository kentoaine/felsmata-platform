import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupFilter, groupParam, one, validate } from "../group-http";
import { HttpError } from "../http";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const name = z.strictObject({ name: z.string().trim().regex(/^.{1,40}$/su) });
const approvalMode = z.enum(["none", "required"]);
const group = z.object({
  id: uuid, name: z.string(), status: z.enum(["active", "stopped"]), created_by: uuid.nullable(), created_at: timestamp,
  join_approval: approvalMode,
});
const member = z.object({
  group_id: uuid, user_id: uuid, role: z.enum(["owner", "member"]), status: z.enum(["active", "pending"]),
  joined_at: timestamp.nullable(), display_name: z.string().nullable().default(null),
});
// 本人が入力した名前だけを受け取る。前後の空白を除いて20字（コードポイント）まで、制御文字なし。空は名前を消す。
const displayName = z.strictObject({
  display_name: z.string().trim().regex(/^\P{Cc}{0,20}$/u).nullable().transform(value => value || null),
});
const memberParam = groupParam.extend({ userId: uuid });
const inviteParam = groupParam.extend({ inviteId: uuid });
const invite = z.strictObject({ token: z.string().min(1).max(1024) });

function limitGroupAction(action: "create" | "accept" | "preview") {
  return createMiddleware<AppEnv>(async (c, next) => {
    const { success } = await c.env.GROUP_LIMITER.limit({ key: `${action}:${c.var.user.userId}` });
    if (!success) throw new HttpError(429, "rate_limited");
    await next();
  });
}

export const groups = new Hono<AppEnv>()
  .post("/", limitGroupAction("create"), validate("json", name.extend({ id: uuid })), async (c) => {
    const { id, name } = c.req.valid("json");
    const groupId = await c.var.db.rpc("fm_group_create", { p_group_id: id, p_name: name }, uuid);
    return c.json({ id: groupId }, 201);
  })
  .get("/", async (c) => c.json({ groups: await c.var.db.select("fm_group_groups", "select=*&order=created_at,id", group) }))
  .post("/invites/accept", limitGroupAction("accept"), validate("json", invite), async (c) => {
    const { token } = c.req.valid("json");
    const status = await c.var.db.rpc("fm_group_accept_invite", { p_token: token }, z.enum(["pending", "active"]));
    return c.json({ status });
  })
  .post("/invites/preview", limitGroupAction("preview"), validate("json", invite), async (c) => {
    const { token } = c.req.valid("json");
    const name = await c.var.db.rpc("fm_group_invite_preview", { p_token: token }, z.string());
    return c.json({ name });
  })
  .get("/:groupId", validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    return c.json(one(await c.var.db.select("fm_group_groups", `id=eq.${groupId}`, group)));
  })
  .patch("/:groupId", validate("param", groupParam), validate("json", name), async (c) => {
    const { groupId } = c.req.valid("param");
    return c.json(one(await c.var.db.update("fm_group_groups", `id=eq.${groupId}`, c.req.valid("json"), group)));
  })
  .get("/:groupId/members", validate("param", groupParam), async (c) => {
    const filter = groupFilter(c.req.valid("param").groupId);
    return c.json({ members: await c.var.db.select("fm_group_memberships", `${filter}&status=in.(active,pending)&order=user_id`, member) });
  })
  .put("/:groupId/display-name", validate("param", groupParam), validate("json", displayName), async (c) => {
    const { groupId } = c.req.valid("param");
    await c.var.db.rpc("fm_group_set_display_name", { p_group_id: groupId, p_name: c.req.valid("json").display_name }, z.unknown());
    return c.body(null, 204);
  })
  .post("/:groupId/members/:userId/approve", validate("param", memberParam), async (c) => {
    const { groupId, userId } = c.req.valid("param");
    await c.var.db.rpc("fm_group_approve_membership", { p_group_id: groupId, p_user_id: userId }, z.unknown());
    return c.body(null, 204);
  })
  .delete("/:groupId/members/:userId", validate("param", memberParam), async (c) => {
    const { groupId, userId } = c.req.valid("param");
    await c.var.db.rpc("fm_group_set_membership", { p_group_id: groupId, p_user_id: userId, p_status: "removed" }, z.unknown());
    return c.body(null, 204);
  })
  .post("/:groupId/leave", validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    await c.var.db.rpc("fm_group_set_membership", { p_group_id: groupId, p_user_id: c.var.user.userId, p_status: "left" }, z.unknown());
    return c.body(null, 204);
  })
  .get("/:groupId/invites", validate("param", groupParam), async (c) => {
    const filter = groupFilter(c.req.valid("param").groupId);
    const query = `${filter}&select=id,created_at,expires_at&revoked_at=is.null&expires_at=gt.${new Date().toISOString()}&order=created_at.desc,id`;
    const invites = await c.var.db.select("fm_group_invites", query, z.object({ id: uuid, created_at: timestamp, expires_at: timestamp }));
    return c.json({ invites });
  })
  .post("/:groupId/invites", validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    const [{ id, token }] = await c.var.db.rpc("fm_group_issue_invite_link", { p_group_id: groupId },
      z.tuple([z.object({ id: uuid, token: z.string().min(1) })]));
    const origin = c.res.headers.get("Access-Control-Allow-Origin");
    c.header("Cache-Control", "no-store");
    return c.json({ id, url: origin ? `${origin}/join#${token}` : null, expires_in_days: 7 }, 201);
  })
  .patch("/:groupId/join-approval", validate("param", groupParam), validate("json", z.strictObject({ mode: approvalMode })), async (c) => {
    const { groupId } = c.req.valid("param");
    await c.var.db.rpc("fm_group_set_join_approval", { p_group_id: groupId, p_mode: c.req.valid("json").mode }, z.unknown());
    return c.body(null, 204);
  })
  .delete("/:groupId/invites/:inviteId", validate("param", inviteParam), async (c) => {
    const { groupId, inviteId } = c.req.valid("param");
    const filter = `${groupFilter(groupId)}&id=eq.${inviteId}`;
    const row = group.pick({ id: true });
    const updated = await c.var.db.update("fm_group_invites", `${filter}&revoked_at=is.null`, { revoked_at: new Date().toISOString() }, row, "id");
    if (!updated.length) one(await c.var.db.select("fm_group_invites", `${filter}&revoked_at=not.is.null&select=id`, row));
    return c.body(null, 204);
  });
