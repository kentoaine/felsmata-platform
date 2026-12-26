import { z } from "zod";
import type { Db } from "../db";
import { profileRow, type ProfileRow } from "../models";

export const AI_CONSENT_VERSION = "ai-v2";
export const DECOMPOSITION_EXCERPT_VERSIONS: readonly string[] = ["ai-v2"];
export const MEMORY_SHAPE_VERSIONS: readonly string[] = [];
export const MCP_PROPOSAL_EMBEDDING_VERSIONS: readonly string[] = ["ai-v2"];

export function hasAIConsent(me: Pick<ProfileRow, "ai_consent_version" | "ai_consent_at">): boolean {
  return me.ai_consent_version === AI_CONSENT_VERSION && z.iso.datetime({ offset: true }).safeParse(me.ai_consent_at).success;
}

export async function hasStoredAIConsent(db: Db, signal: AbortSignal): Promise<boolean> {
  const [profile] = await db.select("fm_profiles", "select=ai_consent_version,ai_consent_at",
    profileRow.pick({ ai_consent_version: true, ai_consent_at: true }), signal);
  return !signal.aborted && !!profile && hasAIConsent(profile);
}
