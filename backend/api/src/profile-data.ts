import type { Db } from "./db";
import { HttpError } from "./http";
import { profileRow, type ProfileRow } from "./models";

export async function loadProfile(db: Db, userId: string): Promise<ProfileRow> {
  const [existing] = await db.select("fm_profiles", "select=*", profileRow);
  if (existing) return existing;
  const [created] = await db.upsert("fm_profiles", "user_id", { user_id: userId }, profileRow);
  if (!created) throw new HttpError(502, "database_error");
  return created;
}

export function allowsAutomaticCalls(row: Pick<ProfileRow, "onboarded_at" | "ring_for_calls"> | undefined) {
  return row?.onboarded_at != null && row.ring_for_calls === true;
}
