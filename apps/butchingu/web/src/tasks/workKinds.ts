import * as z from "zod/mini";
import { apiRequest, json, readJson } from "../api";

export interface WorkKind { kind: string; label: string; unit: string; defaultQuantity: number; maxQuantity: number }
export interface WorkEstimate {
  totalMinutes: number; capped: boolean; phases: { key: string; name: string; minutes: number; skipped: boolean }[];
}
export type LoadWorkKinds = () => Promise<WorkKind[]>;
export type EstimateWork = (kind: string, quantity: number) => Promise<WorkEstimate>;

const kinds = z.object({ kinds: z.array(z.object({
  kind: z.string(), label: z.string(), unit: z.string(), defaultQuantity: z.int(), maxQuantity: z.int(),
})) });
const estimate = z.object({
  totalMinutes: z.number(), capped: z.boolean(),
  phases: z.array(z.object({ key: z.string(), name: z.string(), minutes: z.number(), skipped: z.boolean() })),
});

export const loadWorkKinds: LoadWorkKinds = async () => (await readJson(apiRequest("/v1/task-kinds"), kinds)).kinds;
export const estimateWork: EstimateWork = async (kind, quantity) =>
  readJson(apiRequest("/v1/tasks/estimate", json("POST", { kind, quantity })), estimate);

export function minutesLabel(minutes: number) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return `${rest}分`;
  return rest ? `${hours}時間${rest}分` : `${hours}時間`;
}
