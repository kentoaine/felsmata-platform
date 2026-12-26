import * as z from "zod/mini";
import { apiRequest, readJson } from "../api";
import type { Level } from "./conditions";

export interface MyCondition { day: string; level: Level; score: number; updatedAt: string }
export type LoadMyCondition = (userId?: string) => Promise<MyCondition | null>;

const row = z.union([
  z.object({ day: z.iso.date(), level: z.enum(["good", "steady", "low"]), score: z.number(), updated_at: z.iso.datetime({ offset: true }) }),
  z.object({ day: z.iso.date(), level: z.null(), score: z.null(), updated_at: z.null() }),
]);

export const loadMyCondition: LoadMyCondition = async userId => {
  const today = await readJson(apiRequest("/v1/condition/today", {}, userId), row);
  if (today.level === null) return null;
  return { day: today.day, level: today.level, score: today.score, updatedAt: today.updated_at };
};
