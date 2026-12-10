import * as z from "zod/mini";
import { ApiError, apiRequest, groupPath, json, readJson } from "./api";
import type { ApprovalMode } from "./teams";

const status = z.enum(["active", "pending"]);
const member = z.object({ user_id: z.string(), role: z.enum(["owner", "member"]), status });
export type GroupMember = z.infer<typeof member>;
const memberList = z.object({ members: z.array(member) });
export async function listMembers(groupId: string) {
  return (await readJson(apiRequest(`${groupPath(groupId)}/members`), memberList)).members;
}

const memberPath = (groupId: string, userId: string) => `${groupPath(groupId)}/members/${encodeURIComponent(userId)}` as const;
export function approveMember(groupId: string, userId: string) {
  return apiRequest(`${memberPath(groupId, userId)}/approve`, { method: "POST" });
}
export function removeMember(groupId: string, userId: string) {
  return apiRequest(memberPath(groupId, userId), { method: "DELETE" });
}
export function setJoinApproval(groupId: string, mode: ApprovalMode) {
  return apiRequest(`${groupPath(groupId)}/join-approval`, json("PATCH", { mode }));
}
export async function issueInvite(groupId: string) {
  const result = await readJson(apiRequest(`${groupPath(groupId)}/invites`, { method: "POST" }), z.object({ url: z.nullable(z.url()) }));
  return result.url;
}
export async function acceptInvite(token: string) {
  try {
    return (await readJson(apiRequest("/v1/groups/invites/accept", json("POST", { token })), z.object({ status }))).status;
  } catch (error) {
    if (error instanceof ApiError && error.response.status === 403) {
      const result = z.object({ error: z.enum(["invite_expired", "invite_revoked"]) }).safeParse(await error.response.json().catch(() => null));
      if (result.success) return result.data.error;
      return "invalid";
    }
    throw error;
  }
}
