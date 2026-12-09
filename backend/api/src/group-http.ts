import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { HttpError } from "./http";

export const groupParam = z.object({ groupId: z.uuid() });
export const groupFilter = (id: string) => `group_id=eq.${id}`;

export function validate<T extends "param" | "query" | "json", S extends z.ZodType>(target: T, schema: S) {
  return zValidator(target, schema, (result) => {
    if (!result.success) throw new HttpError(400, "invalid_input");
  });
}

export function one<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new HttpError(404, "not_found");
  return row;
}
