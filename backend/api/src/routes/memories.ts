import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { indexAfterSave } from "../memory/memory-background";
import { activeMemories } from "../memory/memory-search";
import { EMBEDDING_MODEL } from "../ai/sarashina";

const count = z.int().nonnegative();
const timestamp = z.iso.datetime({ offset: true }).nullable();
const searchStatus = z.object({
  memoryCount: count, semanticMemoryCount: count.optional(), embeddedMemoryCount: count, taskCount: count, embeddedTaskCount: count,
  lastEmbeddedAt: timestamp, lastCalculatedAt: timestamp,
  tasks: z.array(z.object({ taskId: z.uuid(), linkCount: count, lastCalculatedAt: timestamp })),
});

export const memories = new Hono<AppEnv>()
  .get("/memories/search-status", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await c.var.db.rpc("fm_memory_search_status", { p_model: EMBEDDING_MODEL }, searchStatus));
  })
  .get("/memories", async (c) => {
    const { long, short } = await activeMemories(c.var.db, new Date().toISOString());
    return c.json({ memories: [...long, ...short] });
  })
  .delete("/memories/:id", zValidator("param", z.object({ id: z.uuid() })), async (c) => {
    await c.var.db.remove("fm_memories", `id=eq.${c.req.valid("param").id}`);
    indexAfterSave(c);
    return c.body(null, 204);
  });
