import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";
import type { Level } from "./conditions";

export interface MyCondition { day: string; level: Level; score: number; updatedAt: string }
export type LoadMyCondition = () => Promise<MyCondition | null>;

const row = z.object({
  day: z.string(), level: z.nullable(z.enum(["good", "steady", "low"])), score: z.nullable(z.number()),
  updated_at: z.nullable(z.iso.datetime({ offset: true })),
});

export const loadMyCondition: LoadMyCondition = async () => {
  const today = await readJson(apiRequest("/v1/condition/today"), row);
  if (today.level === null || today.score === null || today.updated_at === null) return null;
  return { day: today.day, level: today.level, score: today.score, updatedAt: today.updated_at };
};
