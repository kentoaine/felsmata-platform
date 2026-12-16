import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { RECENT_LONG_LIMIT } from "../call-memories";
import type { Db } from "../db";
import { memoryRow, type MemoryRow } from "../models";

const LONG_QUERY = "select=*&kind=eq.long&order=created_at.desc,id.asc";
const SHORT_LIMIT = 20;

export function recentLongMemories(db: Db, scope: "all" | "facts") {
  const filter = scope === "facts" ? "&or=(context_kind.is.null,context_kind.eq.fact)" : "";
  return db.select("fm_memories", `${LONG_QUERY}${filter}&limit=${String(RECENT_LONG_LIMIT)}`, memoryRow);
}

/** 長く覚えることと、期限の切れていない最近のこと。どちらも本人が通話のあとに確かめて反映したものだけ。 */
export async function activeMemories(db: Db, now: string): Promise<{ long: MemoryRow[]; short: MemoryRow[] }> {
  const [preferences, facts, short] = await Promise.all([
    db.selectAll("fm_memories", `${LONG_QUERY}&context_kind=in.(place,time,way)`, memoryRow),
    recentLongMemories(db, "facts"),
    db.select("fm_memories", `select=*&kind=eq.short&expires_at=gt.${encodeURIComponent(now)}&order=created_at.desc&limit=${String(SHORT_LIMIT)}`, memoryRow),
  ]);
  const long = [...preferences, ...facts].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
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
