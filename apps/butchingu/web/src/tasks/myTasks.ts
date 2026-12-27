import * as z from "zod/mini";
import { apiRequest, json, readJson } from "../api";

export interface MyTask { id: string; title: string; dueAt: string | null }
export type ListMyTasks = () => Promise<MyTask[]>;

const rows = z.object({ tasks: z.array(z.object({
  id: z.string(), title: z.string(), due_at: z.nullable(z.iso.datetime({ offset: true })), status: z.string(),
})) });

export const listMyTasks: ListMyTasks = async () => (await readJson(apiRequest("/v1/tasks"), rows)).tasks
  .filter(row => row.status === "open")
  .map(row => ({ id: row.id, title: row.title, dueAt: row.due_at }));

export const toLocalDate = (dueAt: string) => new Date(dueAt).toLocaleDateString("sv-SE");

export interface NewMyTask { title: string; dueDate: string; kind?: string; quantity?: number }
export type CreateMyTask = (task: NewMyTask) => Promise<void>;

const endOfDayTokyo = "T23:59:00+09:00";
export const createMyTask: CreateMyTask = async ({ title, dueDate, kind, quantity }) => {
  const body = {
    title, ...(dueDate ? { dueAt: `${dueDate}${endOfDayTokyo}` } : {}), ...(kind ? { kind, quantity } : {}),
  };
  await readJson(apiRequest("/v1/tasks", json("POST", body)), z.object({ id: z.string() }));
};
