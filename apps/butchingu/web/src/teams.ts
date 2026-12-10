import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";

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
