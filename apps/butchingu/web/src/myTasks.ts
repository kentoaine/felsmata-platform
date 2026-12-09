import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";

// -- 本人の fm_tasks を読むだけ。fm_group_tasks とは混ぜず、グループの API も通らない（T-A〜T-D は未決）。
export interface MyTask { id: string; title: string; dueAt: string | null }
export type ListMyTasks = () => Promise<MyTask[]>;

const rows = z.object({ tasks: z.array(z.object({
  id: z.string(), title: z.string(), due_at: z.nullable(z.iso.datetime({ offset: true })), status: z.enum(["inbox", "open", "done"]),
})) });

export const listMyTasks: ListMyTasks = async () => (await readJson(apiRequest("/v1/tasks"), rows)).tasks
  .filter(row => row.status === "open")
  .map(row => ({ id: row.id, title: row.title, dueAt: row.due_at }));

export const toLocalDate = (dueAt: string) => new Date(dueAt).toLocaleDateString("sv-SE");
