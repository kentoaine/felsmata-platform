import * as z from "zod/mini";
import { apiRequest, json, readJson } from "./api";

export interface Team {
  id: string;
  name: string;
  memberCount?: number;
  status?: "active" | "stopped";
}

export type ListTeams = () => Promise<readonly Team[]>;

const teams = z.object({ groups: z.array(z.object({ id: z.string(), name: z.string(), status: z.enum(["active", "stopped"]) })) });
export const listTeams: ListTeams = async () => (await readJson(apiRequest("/v1/groups"), teams)).groups;

const created = z.object({ id: z.uuid() });
export function createTeam(id: string, name: string) {
  return readJson(apiRequest("/v1/groups", json("POST", { id, name })), created);
}
