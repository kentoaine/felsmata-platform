import { z } from "zod";
import type { Db } from "../db";
import { HttpError } from "../http";
import { normalizedId } from "../models";

/** 通話の中で AI が出した「いつ、何を、何分」の案。計画の検査を通ったものだけが入る。 */
export const callOffer = z.object({
  id: z.string().min(1).max(64),
  taskId: z.uuid().optional(),
  actionId: z.uuid().optional(),
  title: z.string().min(1).max(120),
  startAt: z.iso.datetime({ offset: true }),
  minutes: z.number().int().min(5).max(480),
  spoken: z.string().min(1).max(120),
  source: z.enum(["brief", "tool"]),
});
export type CallOffer = z.infer<typeof callOffer>;

const stored = z.object({ offers: callOffer.array().default([]), offer_revision: z.number().int().default(0) });

async function readOffers(db: Db, callId: string, signal?: AbortSignal) {
  const [row] = await db.select("fm_calls", `select=offers,offer_revision&id=eq.${callId}`, stored, signal);
  return row;
}

export async function loadOffers(db: Db, callId: string): Promise<CallOffer[]> {
  return (await readOffers(db, callId))?.offers ?? [];
}

export async function saveOffers(db: Db, callId: string, offers: CallOffer[], signal?: AbortSignal) {
  if (!offers.length) return;
  const incoming = callOffer.array().parse(offers);
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await readOffers(db, callId, signal);
    if (!row) throw new HttpError(404, "call_not_found");
    const all = new Map(row.offers.map(offer => [offer.id, offer]));
    for (const offer of incoming) if (!all.has(offer.id)) all.set(offer.id, offer);
    if (all.size === row.offers.length) return;
    const [saved] = await db.update("fm_calls",
      `id=eq.${callId}&ended_at=is.null&offer_revision=eq.${String(row.offer_revision)}`,
      { offers: [...all.values()], offer_revision: row.offer_revision + 1 }, normalizedId, "id", signal);
    if (saved) return;
  }
  throw new HttpError(409, "call_offers_changed");
}
