import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { RECENT_LONG_LIMIT } from "../call-memories";
import type { Db } from "../db";
import { memoryColumns } from "../memory-context";
import { memoryRow, type MemoryRow } from "../models";
import type { PlacePreference } from "../place-preferences";
import type { TimePreference } from "../time-preferences";

const LONG_QUERY = "kind=eq.long&order=created_at.desc,id.asc";
const SHORT_LIMIT = 20;
const placementMemory = memoryColumns.and(z.object({ created_at: z.iso.datetime({ offset: true }) }));

export function recentLongMemories(db: Db, scope: "all" | "facts", limit = RECENT_LONG_LIMIT) {
  const filter = scope === "facts" ? "&or=(context_kind.is.null,context_kind.eq.fact)" : "";
  return db.select("fm_memories", `select=*&${LONG_QUERY}${filter}&limit=${String(limit)}`, memoryRow);
}

/** 配置に効かせる本人の自覚。時間帯と場所の向き不向きを1回で読む。読めないときは記憶なしとして配置する。 */
export async function placementPreferences(db: Db): Promise<{ time: TimePreference[]; place: PlacePreference[] }> {
  const rows = await db.selectAll("fm_memories", `select=context_kind,context,created_at&${LONG_QUERY}&context_kind=in.(time,place)`,
    placementMemory, AbortSignal.timeout(2500)).catch(() => []);
  return {
    time: rows.flatMap(({ context_kind, context, created_at }) =>
      context_kind === "time" && context && "startMinute" in context ? [{ context, created_at }] : []),
    place: rows.flatMap(({ context_kind, context, created_at }) =>
      context_kind === "place" && context && "place" in context ? [{ context, created_at }] : []),
  };
}

/** 長く覚えることと、期限の切れていない最近のこと。どちらも本人が通話のあとに確かめて反映したものだけ。 */
export async function activeMemories(db: Db, now: string, factLimit = RECENT_LONG_LIMIT): Promise<{ long: MemoryRow[]; short: MemoryRow[] }> {
  const [preferences, facts, short] = await Promise.all([
    db.selectAll("fm_memories", `select=*&${LONG_QUERY}&context_kind=in.(place,time,way)`, memoryRow),
    recentLongMemories(db, "facts", factLimit),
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
