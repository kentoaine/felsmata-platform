import { z } from "zod";
import type { Db } from "../db";
import { profileRow, type ProfileRow } from "../models";

export const AI_CONSENT_VERSION = "ai-v3";
export const aiConsentVersion = z.enum(["ai-v2", AI_CONSENT_VERSION]);
export type AIConsentVersion = z.infer<typeof aiConsentVersion>;
export const DECOMPOSITION_EXCERPT_VERSIONS: readonly string[] = ["ai-v2", "ai-v3"];
export const MEMORY_SHAPE_VERSIONS: readonly string[] = [];
export const MCP_PROPOSAL_EMBEDDING_VERSIONS: readonly string[] = ["ai-v2", "ai-v3"];

type Consent = Pick<ProfileRow, "ai_consent_version" | "ai_consent_at">;
const consentTime = z.iso.datetime({ offset: true });

export function grantedAIVersion(me: Consent) {
  if (!consentTime.safeParse(me.ai_consent_at).success) return;
  return aiConsentVersion.safeParse(me.ai_consent_version).data;
}

export function hasAIConsent(me: Consent): boolean {
  return grantedAIVersion(me) !== undefined;
}

export async function hasStoredAIConsent(db: Db, signal: AbortSignal, required?: AIConsentVersion): Promise<boolean> {
  const [profile] = await db.select("fm_profiles", "select=ai_consent_version,ai_consent_at",
    profileRow.pick({ ai_consent_version: true, ai_consent_at: true }), signal);
  const version = profile && grantedAIVersion(profile);
  return !signal.aborted && !!version && (!required || version === required);
}
