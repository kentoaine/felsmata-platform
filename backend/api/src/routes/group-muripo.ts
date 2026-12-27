import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { groupParam, one, validate } from "../groups/group-http";
import { HttpError } from "../http";
import { draftInput, makeMuripoDraft } from "../groups/muripo";
import { consentChange, currentConsents, muripoConsent } from "../groups/muripo-consent";

const columns = Object.keys(muripoConsent.shape).join(",");
const meetingParam = groupParam.extend({ meetingId: z.uuid() });
export const consentPath = "/muripo/consents";
export const draftPath = "/:groupId/meetings/:meetingId/muripo/draft";

export const groupMuripo = new Hono<AppEnv>()
  .get(consentPath, async c => {
    const [row] = await c.var.db.select("fm_profiles", `select=${columns}`, muripoConsent);
    return c.json(currentConsents(row));
  })
  .patch(consentPath, validate("json", consentChange), async c => {
    const change = c.req.valid("json");
    const row = one(await c.var.db.upsert("fm_profiles", "user_id", {
      user_id: c.var.user.userId,
      [`muripo_${change.purpose}_version`]: change.enabled ? change.version : null,
      [`muripo_${change.purpose}_at`]: change.enabled ? new Date(Date.now()).toISOString() : null,
    }, muripoConsent, columns));
    return c.json(currentConsents(row));
  })
  .post(draftPath, validate("param", meetingParam), validate("json", draftInput), async c => {
    const { success } = await c.env.GROUP_LIMITER.limit({ key: `muripo:${c.var.user.userId}` });
    if (!success) throw new HttpError(429, "rate_limited");
    const { groupId, meetingId } = c.req.valid("param");
    return c.json(await makeMuripoDraft(c.var.db, c.env, groupId, meetingId, c.req.valid("json")));
  });
