import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { provider } from "../connectors/connector";
import type { Db } from "../db";
import { groupParam, noStore, validate } from "../groups/group-http";
import { HttpError } from "../http";
import { conditionNoticeText, noticeRevision, noticeTargets } from "../groups/notice";

const destination = z.strictObject({
  provider, revision: z.number().int().positive(), workspace_name: z.string().min(1), channel_name: z.string().min(1),
});
const settings = z.strictObject({
  status: z.enum(["off", "enabled", "destination_changed", "consent_required"]),
  scope: z.enum(["hidden", "overall", "axes"]), display_name: z.string(), preview_id: noticeRevision,
  destinations: destination.array().max(provider.options.length),
});
const update = z.discriminatedUnion("enabled", [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true), targets: noticeTargets, preview_id: noticeRevision,
    notice_version: z.literal("notice-v1"), judge_version: z.literal("notice-jev-v1"),
  }),
]);

async function readNotice(db: Db, groupId: string) {
  const [row] = await db.rpc("fm_group_notice", { p_group_id: groupId }, settings.array().max(1));
  if (!row) throw new HttpError(403, "forbidden");
  const { display_name, ...state } = row;
  return { ...state, preview: conditionNoticeText(display_name, "low") };
}

const path = "/:groupId/notice";
export const groupNotices = new Hono<AppEnv>()
  .get(path, noStore, validate("param", groupParam), async c =>
    c.json(await readNotice(c.var.db, c.req.valid("param").groupId)))
  .put(path, noStore, validate("param", groupParam), validate("json", update), async c => {
    const { groupId } = c.req.valid("param");
    const input = c.req.valid("json");
    const consent = input.enabled ? input : null;
    try {
      await c.var.db.rpc("fm_group_set_notice", {
        p_group_id: groupId, p_targets: consent?.targets ?? null, p_preview_id: consent?.preview_id ?? null,
        p_notice_version: consent?.notice_version ?? null, p_judge_version: consent?.judge_version ?? null,
      }, z.unknown());
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error;
      return c.json({ error: "notice_changed", current: await readNotice(c.var.db, groupId) }, 409);
    }
    return c.json(await readNotice(c.var.db, groupId));
  });
