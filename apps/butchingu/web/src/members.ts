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
const inviteLink = z.object({ id: z.string(), created_at: z.iso.datetime({ offset: true }), expires_at: z.iso.datetime({ offset: true }) });
export type InviteLink = z.infer<typeof inviteLink>;

export async function listInvites(groupId: string) {
  return (await readJson(apiRequest(`${groupPath(groupId)}/invites`), z.object({ invites: z.array(inviteLink) }))).invites;
}
export function revokeInvite(groupId: string, id: string) {
  return apiRequest(`${groupPath(groupId)}/invites/${encodeURIComponent(id)}`, { method: "DELETE" });
}
export function issueInvite(groupId: string) {
  return readJson(apiRequest(`${groupPath(groupId)}/invites`, { method: "POST" }), z.object({ id: z.string(), url: z.nullable(z.url()) }));
}
export function previewInvite(token: string) {
  return readJson(apiRequest("/v1/groups/invites/preview", json("POST", { token })), z.object({ name: z.string() }));
}
export function acceptInvite(token: string) {
  return readJson(apiRequest("/v1/groups/invites/accept", json("POST", { token })), z.object({ status }));
}

export async function inviteFailure(error: unknown) {
  if (!(error instanceof ApiError)) return;
  const { response } = error;
  if (response.status !== 403 && response.status !== 400) return;
  const result = z.object({ error: z.enum(["invite_expired", "invite_revoked", "app_required", "forbidden", "invalid_input"]) })
    .safeParse(await response.json().catch(() => null));
  if (!result.success) return;
  const code = result.data.error;
  return code === "forbidden" || code === "invalid_input" ? "invalid" : code;
}
