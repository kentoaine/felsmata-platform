import * as z from "zod/mini";
import { apiRequest, json, readJson } from "../api";

export const groupPath = (id: string) => `/v1/groups/${encodeURIComponent(id)}` as const;

export const approvalMode = z.enum(["none", "required"]);
export type ApprovalMode = z.infer<typeof approvalMode>;

export interface Team {
  id: string;
  name: string;
  join_approval: ApprovalMode;
  memberCount?: number;
  status?: "active" | "stopped";
}

export type ListTeams = () => Promise<readonly Team[]>;

const teams = z.object({ groups: z.array(z.object({ id: z.string(), name: z.string(), join_approval: approvalMode, status: z.enum(["active", "stopped"]) })) });
export const listTeams: ListTeams = async () => (await readJson(apiRequest("/v1/groups"), teams)).groups;

const created = z.object({ id: z.uuid() });
export function createTeam(id: string, name: string) {
  return readJson(apiRequest("/v1/groups", json("POST", { id, name })), created);
}
