import { Hono } from "hono";
import type { AppEnv } from "../auth";
import { noStore, one, validate } from "../group-http";
import { consentChange, currentConsents, muripoConsent } from "../muripo-consent";

const columns = Object.keys(muripoConsent.shape).join(",");

export const groupMuripo = new Hono<AppEnv>()
  .get("/muripo/consents", noStore, async c => {
    const [row] = await c.var.db.select("fm_profiles", `select=${columns}`, muripoConsent);
    return c.json(currentConsents(row));
  })
  .patch("/muripo/consents", noStore, validate("json", consentChange), async c => {
    const change = c.req.valid("json");
    const row = one(await c.var.db.upsert("fm_profiles", "user_id", {
      user_id: c.var.user.userId,
      [`muripo_${change.purpose}_version`]: change.enabled ? change.version : null,
      [`muripo_${change.purpose}_at`]: change.enabled ? new Date(Date.now()).toISOString() : null,
    }, muripoConsent, columns));
    return c.json(currentConsents(row));
  });
