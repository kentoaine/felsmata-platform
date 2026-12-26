import { Hono } from "hono";
import { hasStoredAIConsent } from "../ai/ai-consent";
import type { AppEnv } from "../auth";
import { validate } from "../groups/group-http";
import { HttpError } from "../http";
import { ingest, ingestionInput } from "../memory/ingestion";
import { indexAfterSave } from "../memory/memory-background";

export const ingestions = new Hono<AppEnv>()
  .post("/ingestions", validate("json", ingestionInput), async (c) => {
    if (!await hasStoredAIConsent(c.var.db, AbortSignal.timeout(5000))) throw new HttpError(403, "ai_consent_required");
    const result = await ingest(c.var.db, c.env, c.var.user.userId, c.req.valid("json"));
    if (result.tasks.length) indexAfterSave(c);
    return c.json(result);
  });
