import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";

const TOKEN_URL = "https://api.ouraring.com/oauth/token";
const SLEEP_URL = "https://api.ouraring.com/v2/usercollection/sleep";
const REFRESH_MARGIN_MS = 5 * 60_000;

const tokenRow = z.object({ access_token: z.string(), refresh_token: z.string(), expires_at: z.string() });
const tokenResponse = z.object({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number() });

const sleepDocuments = z.object({
  data: z.array(z.object({
    day: z.iso.date(),
    type: z.string(),
    bedtime_start: z.string(),
    bedtime_end: z.string(),
    total_sleep_duration: z.number().nullable(),
    average_hrv: z.number().nullable(),
    lowest_heart_rate: z.number().nullable(),
  })),
});

async function exchange(env: Env, grant: Record<string, string>): Promise<z.infer<typeof tokenResponse>> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...grant, client_id: env.OURA_CLIENT_ID, client_secret: env.OURA_CLIENT_SECRET }),
    redirect: "manual",
  });
  if (!response.ok) throw new HttpError(502, "oura_token_error");
  return tokenResponse.parse(await response.json());
}

async function store(db: Db, token: z.infer<typeof tokenResponse>): Promise<string> {
  await db.upsert("fm_oura_tokens", "user_id", {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }, tokenRow);
  return token.access_token;
}

async function accessToken(db: Db, env: Env): Promise<string> {
  const [row] = await db.select("fm_oura_tokens", "select=*", tokenRow);
  if (!row) throw new HttpError(404, "oura_not_connected");
  if (Date.parse(row.expires_at) - Date.now() > REFRESH_MARGIN_MS) return row.access_token;
  return store(db, await exchange(env, { grant_type: "refresh_token", refresh_token: row.refresh_token }));
}

export const oura = new Hono<AppEnv>()
  .get("/oura", async (c) => {
    const rows = await c.var.db.select("fm_oura_tokens", "select=expires_at", z.object({ expires_at: z.string() }));
    return c.json({ connected: rows.length > 0, clientId: c.env.OURA_CLIENT_ID });
  })
  .post("/oura/connect", zValidator("json", z.object({ code: z.string().min(1).max(400), redirectUri: z.url() })), async (c) => {
    const input = c.req.valid("json");
    await store(c.var.db, await exchange(c.env, { grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri }));
    return c.json({ connected: true });
  })
  .delete("/oura", async (c) => {
    await c.var.db.remove("fm_oura_tokens", `user_id=eq.${c.var.user.userId}`);
    return c.body(null, 204);
  })
  .get("/oura/sleep", zValidator("query", z.object({ start: z.iso.date(), end: z.iso.date() })), async (c) => {
    const range = c.req.valid("query");
    const token = await accessToken(c.var.db, c.env);
    const response = await fetch(`${SLEEP_URL}?${new URLSearchParams({ start_date: range.start, end_date: range.end }).toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new HttpError(502, "oura_error");
    const nights = sleepDocuments.parse(await response.json()).data
      .filter((night) => night.type === "long_sleep")
      .map((night) => ({
        date: night.day,
        start: night.bedtime_start,
        end: night.bedtime_end,
        asleepMinutes: night.total_sleep_duration === null ? null : Math.round(night.total_sleep_duration / 60),
        hrv: night.average_hrv,
        restingHeartRate: night.lowest_heart_rate,
      }));
    return c.json({ nights });
  });
