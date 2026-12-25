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
export interface TaskSuggestion {
  taskId: string; userId: string | null; reasons?: z.infer<typeof selectionReasons>; experiencedUserIds?: string[];
}
export interface DistributionData { suggestions: TaskSuggestion[]; shortfall?: z.infer<typeof shortfall> }
export interface TaskRequest { id: string; taskId: string; requestedBy: string; userId: string }
export type RequestReply = "accepted" | "declined" | "withdrawn";
export interface TaskData {
  tasks: Task[]; types: TaskType[]; members: Member[]; taskLinks: ReadonlyMap<string, string>;
  requests?: ReadonlyMap<string, TaskRequest>;
}
export type TaskDraft = Pick<Task, "kind" | "title" | "typeId" | "startAt" | "dueAt">;
export type TaskDates = Pick<Task, "startAt" | "dueAt">;
export type TaskPatch = Partial<Pick<Task, "title" | "typeId" | "status" | "startAt" | "dueAt">>;
export interface TaskRepository {
  load(groupId: string): Promise<TaskData>;
  share(groupId: string, fmTaskId: string): Promise<void>;
  unshare(groupId: string, groupTaskId: string): Promise<void>;
  create(groupId: string, draft: TaskDraft): Promise<string>;
  update(groupId: string, taskId: string, patch: TaskPatch): Promise<void>;
  remove(groupId: string, taskId: string): Promise<void>;
  plan(groupId: string, taskId: string): Promise<string>;
  suggestDistribution(groupId: string): Promise<DistributionData>;
  requestTask(groupId: string, request: TaskRequest): Promise<void>;
  resolveRequest(groupId: string, request: TaskRequest, status: RequestReply): Promise<void>;
  assign(groupId: string, taskId: string, userId: string, selected: boolean, options?: { ifUnassigned: boolean }): Promise<void>;
}
export const assignees = (task: Task) => task.kind === "personal" ? [task.createdBy] : task.assigneeIds;
export const canEditTask = (task: Task, member?: Member) => Boolean(member && task.linkDirection !== "to_group"
  && (task.createdBy === member.id || (task.kind === "team" && member.role === "owner")));
export const canDistribute = (task: Task, groupId: string) => task.groupId === groupId && task.kind === "team"
  && task.linkDirection !== "to_group" && task.status !== "done" && !task.assigneeIds.length;
// TODO(Q1): プロフィールの共有範囲が決まったら、共有できる表示名を使う。
export const memberName = (userId: string) => `メンバー ${userId.slice(0, 8)}`;
export const memberInitial = (name: string) => Array.from(name.replace(/^メンバー\s*/, "") || name)[0];
const colors = new Set(["lavender", "blue", "action", "magenta", "text-2"]);
export function typeColor(type?: TaskType) {
  return `var(--${type && colors.has(type.color) ? type.color : "text-2"})`;
}

const id = z.string(), date = z.nullable(z.iso.date());
const created = z.object({ id });
const selectionReasons = z.array(z.enum([
  "light_week", "few_due_in_week", "fewer_recent_requests", "fewest_tasks", "done_same_type",
])).check(z.minLength(1));
const experienced = z.catch(z.optional(z.array(id)), undefined);
const shortfall = z.strictObject({
  count: z.int().check(z.positive()),
  actions: z.array(z.enum(["reduce_scope", "discuss_deadline"])).check(z.minLength(1)),
});
const distribution = z.strictObject({
  suggestions: z.array(z.discriminatedUnion("reason", [
    z.strictObject({
      task_id: id, user_id: id, reason: z.literal("fewest_tasks"), reasons: z.catch(z.optional(selectionReasons), undefined),
      experienced_user_ids: experienced,
    }),
    z.strictObject({ task_id: id, user_id: z.null(), reason: z.literal("no_candidate"), experienced_user_ids: experienced }),
  ])),
  shortfall: z.catch(z.optional(shortfall), undefined),
});
const taskRows = z.object({ requests: z.optional(z.unknown()), tasks: z.array(z.object({
  id, group_id: id, scope: z.enum(["personal", "team"]), title: z.string(), type_id: id, status: z.enum(["todo", "doing", "done"]),
  start_at: date, due_at: date, created_by: id, assignments: z.array(z.object({ user_id: id })),
  linked_fm_task_id: z.nullable(id), linked_direction: z.optional(z.nullable(z.enum(["to_group", "to_felsmata"]))),
})) });
function pendingRequests(groupId: string, rows: unknown) {
  const result = z.array(z.strictObject({
    id, group_id: z.literal(groupId), task_id: id, requested_by: id, user_id: id, status: z.literal("pending"),
  })).safeParse(rows);
  if (!result.success) return;
  const requests = new Map<string, TaskRequest>();
  for (const row of result.data) {
    if (requests.has(row.task_id)) return;
    requests.set(row.task_id, { id: row.id, taskId: row.task_id, requestedBy: row.requested_by, userId: row.user_id });
  }
  return requests;
}
const memberRows = z.object({ members: z.array(z.object({ user_id: id, role: z.enum(["owner", "member"]), status: z.enum(["active", "pending"]) })) });
export type GroupMember = z.infer<typeof memberRows>["members"][number];
const typeRows = z.object({ types: z.array(z.object({ id, name: z.string(), color_token: z.string() })) });
const groupPath = (id: string) => `/v1/groups/${encodeURIComponent(id)}` as const;
export const listGroupMembers = (groupId: string) => readJson(apiRequest(`${groupPath(groupId)}/members`), memberRows);
const taskPath = (group: string, id: string) => `${groupPath(group)}/tasks/${encodeURIComponent(id)}` as const;

export { groupPath };

export const taskRepository: TaskRepository = {
  async load(groupId) {
    const group = groupPath(groupId);
    const [{ tasks: rows, requests }, { types }, { members }] = await Promise.all([
      readJson(apiRequest(`${group}/tasks`), taskRows),
      readJson(apiRequest(`${group}/task-types`), typeRows),
      listGroupMembers(groupId),
    ]);
    const tasks = rows.map(row => ({
      id: row.id, groupId: row.group_id, kind: row.scope, title: row.title, typeId: row.type_id,
      status: row.status, startAt: row.start_at, dueAt: row.due_at, createdBy: row.created_by,
      assigneeIds: row.assignments.map(assignment => assignment.user_id),
      linkedFmTaskId: row.linked_fm_task_id, linkDirection: row.linked_fm_task_id ? (row.linked_direction ?? "to_group") : null,
    }));
    const taskLinks = new Map<string, string>();
    for (const task of tasks) {
      if (task.linkDirection === "to_group" && task.linkedFmTaskId) taskLinks.set(task.linkedFmTaskId, task.id);
    }
    return {
      taskLinks, tasks, requests: pendingRequests(groupId, requests),
      types: types.map(row => ({ id: row.id, name: row.name, color: row.color_token })),
      members: members.filter(row => row.status === "active").map(row => ({
        id: row.user_id, name: memberName(row.user_id), role: row.role,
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
    await apiRequest(taskPath(groupId, taskId), json("PATCH", {
      title: patch.title, type_id: patch.typeId, status: patch.status, start_at: patch.startAt, due_at: patch.dueAt,
    }));
  },
  async remove(groupId, taskId) {
    await apiRequest(taskPath(groupId, taskId), { method: "DELETE" });
  },
  async plan(groupId, taskId) {
    const response = apiRequest(`${taskPath(groupId, taskId)}/plan`, { method: "POST" });
    return (await readJson(response, z.object({ fm_task_id: id }))).fm_task_id;
  },
  async suggestDistribution(groupId) {
    const { suggestions, shortfall } = await readJson(apiRequest(`${groupPath(groupId)}/tasks/distribution?details=1`), distribution);
    return {
      suggestions: suggestions.map(row => ({
        taskId: row.task_id, userId: row.user_id, reasons: row.reason === "fewest_tasks" ? row.reasons : undefined,
        experiencedUserIds: row.experienced_user_ids,
      })),
      shortfall,
    };
  },
  async requestTask(groupId, { id, taskId, userId, requestedBy }) {
    const body = json("POST", { id, user_id: userId });
    await readJson(apiRequest(`${taskPath(groupId, taskId)}/requests`, body, requestedBy),
      z.strictObject({ id: z.literal(id), status: z.literal("pending") }));
  },
  async resolveRequest(groupId, { id, taskId, requestedBy, userId }, status) {
    const actor = status === "withdrawn" ? requestedBy : userId;
    const path = `${taskPath(groupId, taskId)}/requests/${encodeURIComponent(id)}` as const;
    await readJson(apiRequest(path, json("PATCH", { status }), actor),
      z.strictObject({ id: z.literal(id), status: z.literal(status) }));
  },
  async assign(groupId, taskId, userId, selected, options) {
    const path = `${taskPath(groupId, taskId)}/assignments` as const;
    if (selected) await apiRequest(path, json("POST", { user_id: userId, if_unassigned: options?.ifUnassigned }));
    else await apiRequest(`${path}/${encodeURIComponent(userId)}`, { method: "DELETE" });
  },
};
