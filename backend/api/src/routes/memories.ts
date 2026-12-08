import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { memoryRow, type MemoryRow } from "../models";

const LONG_LIMIT = 40;
const SHORT_LIMIT = 20;

/** 長く覚えることと、期限の切れていない最近のこと。どちらも本人が通話のあとに確かめて反映したものだけ。 */
export async function activeMemories(db: Db, now: string): Promise<{ long: MemoryRow[]; short: MemoryRow[] }> {
  const [long, short] = await Promise.all([
    db.select("fm_memories", `select=*&kind=eq.long&order=created_at.desc&limit=${String(LONG_LIMIT)}`, memoryRow),
    db.select("fm_memories", `select=*&kind=eq.short&expires_at=gt.${now}&order=created_at.desc&limit=${String(SHORT_LIMIT)}`, memoryRow),
  ]);
  return { long, short };
}

export const memories = new Hono<AppEnv>()
  .get("/memories", async (c) => {
    const { long, short } = await activeMemories(c.var.db, new Date().toISOString());
    return c.json({ memories: [...long, ...short] });
  })
  .delete("/memories/:id", zValidator("param", z.object({ id: z.uuid() })), async (c) => {
    await c.var.db.remove("fm_memories", `id=eq.${c.req.valid("param").id}`);
    return c.body(null, 204);
  });
