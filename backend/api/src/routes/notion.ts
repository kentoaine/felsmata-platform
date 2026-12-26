import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import {
  authorizationUrl, grant, listDatabases, NOTION_CALLBACK_PATH, NotionUnauthorized,
  openRows, openState, revoke, sealState,
  type TokenGrant,
} from "../connectors/notion";
import { listSources, openAllCandidates, openPageTodos } from "../connectors/notion-pages";

const APP_RETURN = "felsmata://notion";
const notionIdParam = z.object({ id: z.string().regex(/^[0-9a-f-]{32,36}$/i) });
const tokenRow = z.object({ access_token: z.string(), refresh_token: z.string().nullable() });
const savedRow = z.object({ user_id: z.uuid() });
const statusRow = z.object({ workspace_name: z.string() });

function configured(env: Env): boolean {
  return Boolean(env.NOTION_CLIENT_ID && env.NOTION_CLIENT_SECRET);
}

async function save(db: Db, token: TokenGrant): Promise<void> {
  await db.upsert("fm_notion_tokens", "user_id", {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    bot_id: token.bot_id,
    workspace_name: (token.workspace_name ?? "").slice(0, 100),
    updated_at: new Date().toISOString(),
  }, savedRow);
}

async function savedToken(db: Db): Promise<z.infer<typeof tokenRow>> {
  const [row] = await db.select("fm_notion_tokens", "select=access_token,refresh_token", tokenRow);
  if (!row) throw new HttpError(404, "notion_not_connected");
  return row;
}

async function reauthorizeOnUnauthorized<T>(attempt: Promise<T>): Promise<T> {
  try {
    return await attempt;
  } catch (error) {
    if (error instanceof NotionUnauthorized) throw new HttpError(409, "notion_reauthorization_required");
    throw error;
  }
}

/** Notion が 401 を返したら、更新用トークンで一度だけ取り直す。 */
async function withNotion<T>(db: Db, env: Env, use: (token: string) => Promise<T>): Promise<T> {
  const row = await savedToken(db);
  try {
    return await use(row.access_token);
  } catch (error) {
    if (!(error instanceof NotionUnauthorized)) throw error;
    if (!row.refresh_token) throw new HttpError(409, "notion_reauthorization_required");
    const fresh = await grant(env, { grant_type: "refresh_token", refresh_token: row.refresh_token });
    await save(db, fresh);
    return reauthorizeOnUnauthorized(use(fresh.access_token));
  }
}

async function importedIds(db: Db): Promise<Set<string>> {
  const rows = await db.select("fm_tasks", "select=external_id&external_id=like.notion:*", z.object({ external_id: z.string() }));
  return new Set(rows.map((row) => row.external_id));
}

export const notion = new Hono<AppEnv>()
  .get("/notion", async (c) => {
    if (!configured(c.env)) return c.json({ configured: false, connected: false, workspaceName: null });
    const [row] = await c.var.db.select("fm_notion_tokens", "select=workspace_name", statusRow);
    return c.json({ configured: true, connected: row !== undefined, workspaceName: row?.workspace_name ?? null });
  })
  .post("/notion/authorize", async (c) => {
    const redirectUri = new URL(NOTION_CALLBACK_PATH, c.req.url).href;
    const state = await sealState(c.env, c.var.user.userId, redirectUri);
    return c.json({ url: authorizationUrl(c.env, redirectUri, state) });
  })
  .post("/notion/connect", zValidator("json", z.object({
    code: z.string().min(1).max(4096),
    state: z.string().min(1).max(4096),
  })), async (c) => {
    const input = c.req.valid("json");
    const state = await openState(c.env, input.state);
    if (state.userId !== c.var.user.userId) throw new HttpError(400, "invalid_oauth_state");
    const token = await grant(c.env, { grant_type: "authorization_code", code: input.code, redirect_uri: state.redirectUri });
    await save(c.var.db, token);
    return c.json({ connected: true, workspaceName: token.workspace_name ?? null });
  })
  .delete("/notion", async (c) => {
    const [row] = await c.var.db.select("fm_notion_tokens", "select=access_token,refresh_token", tokenRow);
    if (row && configured(c.env)) await revoke(c.env, row.access_token);
    await c.var.db.remove("fm_notion_tokens", `user_id=eq.${c.var.user.userId}`);
    return c.body(null, 204);
  })
  .get("/notion/databases", async (c) => {
    const databases = await withNotion(c.var.db, c.env, listDatabases);
    return c.json({ databases });
  })
  .get("/notion/sources", async (c) => {
    const sources = await withNotion(c.var.db, c.env, listSources);
    return c.json({ sources });
  })
  .get("/notion/candidates", async (c) => {
    const [bundle, imported] = await Promise.all([
      withNotion(c.var.db, c.env, (token) => openAllCandidates(token, c.env.TIME_ZONE)),
      importedIds(c.var.db),
    ]);
    return c.json({
      sources: bundle.sources,
      rows: bundle.rows.filter((row) => !imported.has(row.externalId)),
      truncated: bundle.truncated,
    });
  })
  .get("/notion/databases/:id/rows", zValidator("param", notionIdParam), async (c) => {
    const id = c.req.valid("param").id;
    const [rows, imported] = await Promise.all([
      withNotion(c.var.db, c.env, (token) => openRows(token, id, c.env.TIME_ZONE)),
      importedIds(c.var.db),
    ]);
    return c.json({ rows: rows.filter((row) => !imported.has(row.externalId)) });
  })
  .get("/notion/pages/:id/rows", zValidator("param", notionIdParam), async (c) => {
    const id = c.req.valid("param").id;
    const [result, imported] = await Promise.all([
      withNotion(c.var.db, c.env, (token) => openPageTodos(token, id, c.env.TIME_ZONE)),
      importedIds(c.var.db),
    ]);
    return c.json({
      rows: result.rows.filter((row) => !imported.has(row.externalId)),
      truncated: result.truncated,
    });
  });

/** Notion の認可画面からの戻り先。利用者のトークンは届かないので、検証した code と state をアプリに渡すだけにする。 */
export const notionCallback = new Hono<AppEnv>()
  .get(NOTION_CALLBACK_PATH, async (c) => {
    const params = new URL(c.req.url).searchParams;
    const state = params.get("state");
    if (!state || state.length > 4096) throw new HttpError(400, "invalid_oauth_state");
    await openState(c.env, state);
    const code = params.get("code");
    const back = new URL(APP_RETURN);
    if (code && code.length <= 4096 && !params.has("error")) {
      back.search = new URLSearchParams({ code, state }).toString();
    } else {
      back.search = new URLSearchParams({ error: "denied" }).toString();
    }
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(back.href, 302);
  });
