import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupFilter, groupParam, one, validate } from "../group-http";
import { HttpError } from "../http";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const name = z.strictObject({ name: z.string().trim().regex(/^.{1,40}$/su) });
const group = z.object({
  id: uuid, name: z.string(), status: z.enum(["active", "stopped"]), created_by: uuid.nullable(), created_at: timestamp,
});
const member = z.object({
  group_id: uuid, user_id: uuid, role: z.enum(["owner", "member"]), status: z.enum(["active", "pending"]),
  joined_at: timestamp.nullable(),
});
// TODO(Q1): 共有範囲の決定後に、同意した段階の取得を追加する。
const memberParam = groupParam.extend({ userId: uuid });
const inviteParam = groupParam.extend({ inviteId: uuid });
const invite = z.strictObject({ token: z.string().min(1).max(1024) });

function limitGroupAction(action: "create" | "accept") {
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
  // TODO(Q17): 招待の発行経路は owner にリンクを渡す方法が決まってから追加する。
  .delete("/:groupId/invites/:inviteId", validate("param", inviteParam), async (c) => {
    const { groupId, inviteId } = c.req.valid("param");
    const filter = `${groupFilter(groupId)}&id=eq.${inviteId}&revoked_at=is.null`;
    one(await c.var.db.update("fm_group_invites", filter, { revoked_at: new Date().toISOString() }, group.pick({ id: true }), "id"));
    return c.body(null, 204);
  })
  .post("/invites/accept", limitGroupAction("accept"), validate("json", invite), async (c) => {
    const { token } = c.req.valid("json");
    // TODO(Q6): 承認モードの選択は未決。所属の状態は招待受け入れ関数が返す。
    const status = await c.var.db.rpc("fm_group_accept_invite", { p_token: token }, z.enum(["pending", "active"]));
    return c.json({ status });
  });
