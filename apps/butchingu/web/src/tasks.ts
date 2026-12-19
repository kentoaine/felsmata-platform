import * as z from "zod/mini";
import { apiRequest, json, readJson } from "./api";

export const statusLabels = { todo: "未着手", doing: "実行中", done: "完了" };
// -- Q8/Q14 おすすめ案で仮置き。fm_group_* は fm_tasks と独立。owner が管理する種類から1つ選び、個人タスクは作成者の在籍中だけ共有する。
export interface Task {
  id: string; groupId: string; kind: "personal" | "team"; title: string; typeId: string;
  status: keyof typeof statusLabels; startAt?: string | null; dueAt?: string | null;
  createdBy: string; assigneeIds: string[]; linkedFmTaskId?: string | null; linkDirection?: "to_group" | "to_felsmata" | null;
}
export interface TaskType { id: string; name: string; color: string }
export interface Member { id: string; name: string; role: "owner" | "member" }
export interface TaskSuggestion { taskId: string; userId: string | null }
export interface TaskData { tasks: Task[]; types: TaskType[]; members: Member[]; taskLinks: ReadonlyMap<string, string> }
export type TaskDraft = Pick<Task, "kind" | "title" | "typeId" | "startAt" | "dueAt">;
export type TaskPatch = Partial<Pick<Task, "status" | "startAt" | "dueAt">>;
export interface TaskRepository {
  load(groupId: string): Promise<TaskData>;
  share(groupId: string, fmTaskId: string): Promise<void>;
  unshare(groupId: string, groupTaskId: string): Promise<void>;
  create(groupId: string, draft: TaskDraft): Promise<string>;
  update(groupId: string, taskId: string, patch: TaskPatch): Promise<void>;
  remove(groupId: string, taskId: string): Promise<void>;
  plan(groupId: string, taskId: string): Promise<string>;
  suggestDistribution(groupId: string): Promise<TaskSuggestion[]>;
  assign(groupId: string, taskId: string, userId: string, selected: boolean, options?: { ifUnassigned: boolean }): Promise<void>;
}
export const assignees = (task: Task) => task.kind === "personal" ? [task.createdBy] : task.assigneeIds;
export const canDistribute = (task: Task, groupId: string) => task.groupId === groupId && task.kind === "team"
  && task.linkDirection !== "to_group" && task.status !== "done" && !task.assigneeIds.length;
export const unnamedMember = "メンバー";
// 本人が付けたチームごとの表示名を使う。付けていない人は、参加した順の番号で呼ぶ（ID の断片は出さない）。
export function memberLabels(rows: readonly Pick<GroupMember, "user_id" | "joined_at" | "display_name">[]) {
  const order = [...rows].sort((a, b) => Number(!a.joined_at) - Number(!b.joined_at)
    || (a.joined_at ?? "").localeCompare(b.joined_at ?? "") || a.user_id.localeCompare(b.user_id));
  return new Map(order.map((row, index) => [row.user_id, row.display_name ?? `${unnamedMember} ${index + 1}`]));
}
export const memberInitial = (name: string) => Array.from(name.replace(/^メンバー\s*/, "") || name)[0];
const colors = new Set(["lavender", "blue", "action", "magenta", "text-2"]);
export function typeColor(type?: TaskType) {
  return `var(--${type && colors.has(type.color) ? type.color : "text-2"})`;
}

const id = z.string(), date = z.nullable(z.iso.date());
const created = z.object({ id });
const distribution = z.strictObject({ suggestions: z.array(z.discriminatedUnion("reason", [
  z.strictObject({ task_id: id, user_id: id, reason: z.literal("fewest_tasks") }),
  z.strictObject({ task_id: id, user_id: z.null(), reason: z.literal("no_candidate") }),
])) });
const taskRows = z.object({ tasks: z.array(z.object({
  id, group_id: id, scope: z.enum(["personal", "team"]), title: z.string(), type_id: id, status: z.enum(["todo", "doing", "done"]),
  start_at: date, due_at: date, created_by: id, assignments: z.array(z.object({ user_id: id })),
  linked_fm_task_id: z.nullable(id), linked_direction: z.optional(z.nullable(z.enum(["to_group", "to_felsmata"]))),
})) });
const memberRows = z.object({ members: z.array(z.object({
  user_id: id, role: z.enum(["owner", "member"]), status: z.enum(["active", "pending"]),
  joined_at: z.optional(z.nullable(z.iso.datetime({ offset: true }))), display_name: z.optional(z.nullable(z.string())),
})) });
export type GroupMember = z.infer<typeof memberRows>["members"][number];
const typeRows = z.object({ types: z.array(z.object({ id, name: z.string(), color_token: z.string() })) });
const groupPath = (id: string) => `/v1/groups/${encodeURIComponent(id)}` as const;
export const listGroupMembers = (groupId: string) => readJson(apiRequest(`${groupPath(groupId)}/members`), memberRows);
export async function listTaskTypes(groupId: string): Promise<TaskType[]> {
  const { types } = await readJson(apiRequest(`${groupPath(groupId)}/task-types`), typeRows);
  return types.map(row => ({ id: row.id, name: row.name, color: row.color_token }));
}
const taskPath = (group: string, id: string) => `${groupPath(group)}/tasks/${encodeURIComponent(id)}` as const;

export { groupPath };

export const taskRepository: TaskRepository = {
  async load(groupId) {
    const group = groupPath(groupId);
    const [{ tasks: rows }, types, { members }] = await Promise.all([
      readJson(apiRequest(`${group}/tasks`), taskRows), listTaskTypes(groupId), listGroupMembers(groupId),
    ]);
    const tasks = rows.map(row => ({
      id: row.id, groupId: row.group_id, kind: row.scope, title: row.title, typeId: row.type_id,
      status: row.status, startAt: row.start_at, dueAt: row.due_at, createdBy: row.created_by,
      assigneeIds: row.assignments.map(assignment => assignment.user_id),
      linkedFmTaskId: row.linked_fm_task_id, linkDirection: row.linked_fm_task_id ? (row.linked_direction ?? "to_group") : null,
    }));
    const names = memberLabels(members);
    const taskLinks = new Map<string, string>();
    for (const task of tasks) {
      if (task.linkDirection === "to_group" && task.linkedFmTaskId) taskLinks.set(task.linkedFmTaskId, task.id);
    }
    return {
      taskLinks, tasks, types,
      members: members.filter(row => row.status === "active").map(row => ({
        id: row.user_id, name: names.get(row.user_id) ?? unnamedMember, role: row.role,
      })),
    };
  },
  async share(groupId, fmTaskId) {
    await apiRequest(`${groupPath(groupId)}/task-links`, json("POST", { fm_task_id: fmTaskId }));
  },
  async unshare(groupId, groupTaskId) {
    await apiRequest(`${groupPath(groupId)}/task-links/${encodeURIComponent(groupTaskId)}`, { method: "DELETE" });
  },
  async create(groupId, draft) {
    const body = { scope: draft.kind, title: draft.title, type_id: draft.typeId, start_at: draft.startAt, due_at: draft.dueAt };
    return (await readJson(apiRequest(`${groupPath(groupId)}/tasks`, json("POST", body)), created)).id;
  },
  async update(groupId, taskId, patch) {
    await apiRequest(taskPath(groupId, taskId), json("PATCH", { status: patch.status, start_at: patch.startAt, due_at: patch.dueAt }));
  },
  async remove(groupId, taskId) {
    await apiRequest(taskPath(groupId, taskId), { method: "DELETE" });
  },
  async plan(groupId, taskId) {
    const response = apiRequest(`${taskPath(groupId, taskId)}/plan`, { method: "POST" });
    return (await readJson(response, z.object({ fm_task_id: id }))).fm_task_id;
  },
  async suggestDistribution(groupId) {
    const { suggestions } = await readJson(apiRequest(`${groupPath(groupId)}/tasks/distribution`), distribution);
    return suggestions.map(row => ({ taskId: row.task_id, userId: row.user_id }));
  },
  async assign(groupId, taskId, userId, selected, options) {
    const path = `${taskPath(groupId, taskId)}/assignments` as const;
    if (selected) await apiRequest(path, json("POST", { user_id: userId, if_unassigned: options?.ifUnassigned }));
    else await apiRequest(`${path}/${encodeURIComponent(userId)}`, { method: "DELETE" });
  },
};
