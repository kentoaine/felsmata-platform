import { ApiRequestError, apiRequest, json } from "./api";
import { groupPath, listGroupMembers, listTaskTypes, type TaskType } from "./tasks";

export const fallbackTypeId = "00000000-0000-0000-0000-000000000000";
export const typeColors = ["lavender", "blue", "action", "magenta"] as const;

export interface TeamSettings { owner: boolean; types: TaskType[] }
export interface TeamSettingsRepository {
  load(groupId: string, userId: string): Promise<TeamSettings>;
  rename(groupId: string, name: string): Promise<void>;
  leave(groupId: string): Promise<void>;
  addType(groupId: string, name: string, color: string): Promise<void>;
  renameType(groupId: string, typeId: string, name: string): Promise<void>;
  removeType(groupId: string, typeId: string): Promise<void>;
}

const typePath = (groupId: string, typeId: string) => `${groupPath(groupId)}/task-types/${encodeURIComponent(typeId)}` as const;

export const teamSettingsRepository: TeamSettingsRepository = {
  async load(groupId, userId) {
    const [{ members }, types] = await Promise.all([listGroupMembers(groupId), listTaskTypes(groupId)]);
    return { types, owner: members.some(row => row.user_id === userId && row.role === "owner" && row.status === "active") };
  },
  async rename(groupId, name) {
    await apiRequest(groupPath(groupId), json("PATCH", { name }));
  },
  async leave(groupId) {
    await apiRequest(`${groupPath(groupId)}/leave`, { method: "POST" });
  },
  async addType(groupId, name, color) {
    await apiRequest(`${groupPath(groupId)}/task-types`, json("POST", { name, color_token: color }));
  },
  async renameType(groupId, typeId, name) {
    await apiRequest(typePath(groupId, typeId), json("PATCH", { name }));
  },
  async removeType(groupId, typeId) {
    await apiRequest(typePath(groupId, typeId), { method: "DELETE" });
  },
};

export const failedWith = (error: unknown, status: number) => error instanceof ApiRequestError && error.status === status;
