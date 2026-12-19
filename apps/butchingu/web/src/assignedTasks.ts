import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";

export interface AssignedTask {
  id: string; groupId: string; groupName: string; title: string; status: "todo" | "doing"; dueAt: string | null;
}
export type ListAssignedTasks = () => Promise<AssignedTask[]>;

const rows = z.object({ tasks: z.array(z.object({
  id: z.string(), group_id: z.string(), group_name: z.string(), title: z.string(),
  status: z.enum(["todo", "doing"]), due_at: z.nullable(z.iso.date()), fm_task_id: z.nullable(z.string()),
})) });

export const listAssignedTasks: ListAssignedTasks = async () => (await readJson(apiRequest("/v1/groups/my-tasks"), rows)).tasks
  .map(row => ({ id: row.id, groupId: row.group_id, groupName: row.group_name, title: row.title, status: row.status, dueAt: row.due_at }));
