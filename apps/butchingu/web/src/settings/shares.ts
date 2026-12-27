import * as z from "zod/mini";
import { ApiError, apiRequest, json, readJson } from "../api";
import { groupPath } from "../teams/teams";

export type ShareScope = "hidden" | "overall" | "axes";
const scope = z.enum(["hidden", "overall", "axes"]);
const timestamp = z.iso.datetime({ offset: true });
const share = z.object({
  scope, policy_version: z.nullable(z.string()), confirmed_at: z.nullable(timestamp), consent_current: z.boolean(),
});
export type Share = z.infer<typeof share>;
const shares = z.object({ shares: z.array(z.object({ group_id: z.string(), scope, consent_current: z.boolean() })) });
export type TeamShare = z.infer<typeof shares>["shares"][number];

export const getShare = (groupId: string) => readJson(apiRequest(`${groupPath(groupId)}/share`), share);
export const listShares = async () => (await readJson(apiRequest("/v1/groups/shares"), shares)).shares;
export async function saveShare(groupId: string, next: "hidden" | { scope: "overall"; policyVersion: string }) {
  const body = next === "hidden" ? { scope: next } : { scope: next.scope, policy_version: next.policyVersion };
  await apiRequest(`${groupPath(groupId)}/share`, json("PATCH", body));
}
export const hideAllShares = () => apiRequest("/v1/groups/shares/hide-all", { method: "POST" });

const failure = z.object({ error: z.enum(["consent_version_not_approved", "share_scope_not_allowed"]) });
export async function shareFailure(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return;
  const result = failure.safeParse(await error.response.json().catch(() => null));
  return result.success ? result.data.error : undefined;
}
