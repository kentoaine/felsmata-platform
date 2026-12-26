import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { listContext, replyContext } from "../memory/context-items";
import { indexAfterSave } from "../memory/memory-background";

const reply = z.strictObject({ accept: z.boolean(), structured: z.record(z.string(), z.unknown()).optional() });

export const context = new Hono<AppEnv>()
  .get("/context", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await listContext(c.var.db, new Date().toISOString()));
  })
  .post("/context/:id/reply", zValidator("param", z.object({ id: z.uuid() })), zValidator("json", reply), async (c) => {
    const item = await replyContext(c.var.db, c.req.valid("param").id, c.req.valid("json"));
    if (item.kind !== "routine" && item.kind !== "commitment") indexAfterSave(c);
    return c.json(item);
  });
