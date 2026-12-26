import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth";
import type { Env } from "../env";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { HttpError } from "../http";

export const groupParam = z.object({ groupId: z.uuid() });
export const groupFilter = (id: string) => `group_id=eq.${id}`;

export const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

// PostgREST の行数の上限（db-max-rows）は Supabase の既定の 1000 を前提にし、1000 行に達したら切れた一覧として 502 にする。
// 上限を 1000 より小さく設定すると切れたことに気づけないので、設定を変えるときはこの値も合わせる。
const listLimit = 1000;
export function checkListLimit(rows: readonly unknown[]) {
  if (rows.length >= listLimit) throw new HttpError(502, "database_error");
}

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

/** ブッチングの WEB として登録した https の Origin だけを許す（BUTCHINGU_WEB_ORIGINS、カンマ区切り）。 */
export function butchinguWebOrigin(origin: string, c: Pick<Context<AppEnv>, "env">): string | null {
  if (!origin.startsWith("https://")) return null;
  const allowed = c.env.BUTCHINGU_WEB_ORIGINS?.split(",").some((entry) => entry.trim() === origin);
  return allowed ? origin : null;
}

export function teamWebUrl(env: Env, groupId: string) {
  for (const entry of env.BUTCHINGU_WEB_ORIGINS?.split(",") ?? []) {
    const origin = entry.trim();
    if (butchinguWebOrigin(origin, { env }) && URL.canParse(origin) && new URL(origin).origin === origin) {
      return `${origin}/t/${groupId}`;
    }
  }
}
