import { atLocal } from "@felsmata/rhythm";
import { EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import type { Env } from "./env";
import { HttpError } from "./http";

/** 2026-12-01 から、データベースの中身は data source として読む。検索と行の読み出しは filter_properties がないと題名しか返さない。 */
export const NOTION_VERSION = "2026-12-01";
export const NOTION_CALLBACK_PATH = "/oauth/notion/callback";
const API = "https://api.notion.com/v1";
const STATE_AUDIENCE = "felsmata-notion-oauth";
const MAX_PAGES = 10;

export const tokenGrant = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullable(),
  bot_id: z.string().min(1),
  workspace_name: z.string().nullable().optional(),
});
export type TokenGrant = z.infer<typeof tokenGrant>;

export class NotionUnauthorized extends Error {}

export function notionClient(env: Env): { id: string; secret: string } {
  if (!env.NOTION_CLIENT_ID || !env.NOTION_CLIENT_SECRET) throw new HttpError(503, "notion_not_configured");
  return { id: env.NOTION_CLIENT_ID, secret: env.NOTION_CLIENT_SECRET };
}

async function stateKey(secret: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${STATE_AUDIENCE}:${secret}`)));
}

/** 認可の往復に持たせる state。中身は暗号化され、本人の ID と戻り先を 10 分だけ結びつける。 */
export async function sealState(env: Env, userId: string, redirectUri: string): Promise<string> {
  return new EncryptJWT({ redirectUri })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(userId)
    .setJti(crypto.randomUUID())
    .setAudience(STATE_AUDIENCE)
    .setExpirationTime("10m")
    .encrypt(await stateKey(notionClient(env).secret));
}

export async function openState(env: Env, state: string): Promise<{ userId: string; redirectUri: string }> {
  const key = await stateKey(notionClient(env).secret);
  const { payload } = await jwtDecrypt(state, key, {
    audience: STATE_AUDIENCE,
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
    requiredClaims: ["exp", "jti", "sub"],
  }).catch(() => {
    throw new HttpError(400, "invalid_oauth_state");
  });
  if (typeof payload.sub !== "string" || typeof payload.redirectUri !== "string") throw new HttpError(400, "invalid_oauth_state");
  return { userId: payload.sub, redirectUri: payload.redirectUri };
}

export function authorizationUrl(env: Env, redirectUri: string, state: string): string {
  const url = new URL(`${API}/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: notionClient(env).id,
    owner: "user",
    response_type: "code",
    redirect_uri: redirectUri,
    state,
  }).toString();
  return url.href;
}

async function oauth(env: Env, action: "token" | "revoke", body: Record<string, string>): Promise<Response> {
  const client = notionClient(env);
  return fetch(`${API}/oauth/${action}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      "Notion-Version": NOTION_VERSION,
      Authorization: `Basic ${btoa(`${client.id}:${client.secret}`)}`,
    },
    body: JSON.stringify(body),
  });
}

export async function grant(env: Env, body: Record<string, string>): Promise<TokenGrant> {
  const response = await oauth(env, "token", body);
  if (response.status === 400) throw new HttpError(409, "notion_reauthorization_required");
  if (!response.ok) throw new HttpError(502, "notion_token_error");
  return tokenGrant.parse(await response.json());
}

/** Notion 側の接続を取り消す。すでに無効なトークン（400）は取り消し済みとして扱う。 */
export async function revoke(env: Env, accessToken: string): Promise<void> {
  const response = await oauth(env, "revoke", { token: accessToken });
  if (!response.ok && response.status !== 400) throw new HttpError(502, "notion_revoke_error");
}

async function call(token: string, path: string, init: { method: "GET" | "POST"; body?: object }): Promise<unknown> {
  const response = await fetch(`${API}${path}`, {
    method: init.method,
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  if (response.status === 401) throw new NotionUnauthorized();
  if (response.status === 404) throw new HttpError(404, "notion_not_found");
  if (!response.ok) throw new HttpError(502, "notion_error");
  return response.json();
}

const richText = z.array(z.object({ plain_text: z.string() })).catch([]);
const listPage = z.object({ results: z.array(z.unknown()), has_more: z.boolean(), next_cursor: z.string().nullable() });

function plain(value: unknown): string {
  return richText.parse(value).map((run) => run.plain_text).join("").trim();
}

async function allResults(read: (cursor: string | undefined) => Promise<unknown>): Promise<unknown[]> {
  const results: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = listPage.parse(await read(cursor));
    results.push(...body.results);
    if (!body.has_more || !body.next_cursor || seen.has(body.next_cursor)) break;
    seen.add(body.next_cursor);
    cursor = body.next_cursor;
  }
  return results;
}

const dataSource = z.object({
  object: z.literal("data_source"),
  id: z.string(),
  title: z.unknown(),
  in_trash: z.boolean().optional(),
});

export interface NotionDatabase { id: string; title: string }

export async function listDatabases(token: string): Promise<NotionDatabase[]> {
  const results = await allResults((cursor) => call(token, "/search", {
    method: "POST",
    body: { filter: { property: "object", value: "data_source" }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
  }));
  return results.flatMap((row) => {
    const parsed = dataSource.safeParse(row);
    if (!parsed.success || parsed.data.in_trash === true) return [];
    return [{ id: parsed.data.id, title: plain(parsed.data.title) }];
  });
}

const option = z.object({ id: z.string(), name: z.string() });
const property = z.object({
  id: z.string(),
  type: z.string(),
  status: z.object({
    options: z.array(option),
    groups: z.array(z.object({ name: z.string(), option_ids: z.array(z.string()) })),
  }).optional(),
});
const schema = z.object({ properties: z.record(z.string(), property) });
type Property = z.infer<typeof property> & { name: string };

interface Fields {
  title: Property;
  due?: Property;
  status?: Property;
  completed: Set<string>;
  checkbox?: Property;
  notes: Property[];
  labels: Property[];
}

const DUE_NAME = /締切|締め切り|期限|期日|due|deadline/i;

/** 列の型から、題名・締切・完了・中身を分かるための列を選ぶ。完了は status の Complete グループ、なければ最初の checkbox。 */
export function selectFields(properties: Record<string, z.infer<typeof property>>): Fields {
  const all: Property[] = Object.entries(properties).map(([name, value]) => ({ ...value, name }));
  const title = all.find((field) => field.type === "title");
  if (!title) throw new HttpError(422, "notion_no_title");
  const dates = all.filter((field) => field.type === "date");
  const status = all.find((field) => field.type === "status");
  const complete = new Set(status?.status?.groups.find((group) => group.name === "Complete")?.option_ids ?? []);
  return {
    title,
    due: dates.find((field) => DUE_NAME.test(field.name)) ?? dates[0],
    status,
    completed: new Set(status?.status?.options.filter((entry) => complete.has(entry.id)).map((entry) => entry.name) ?? []),
    checkbox: status ? undefined : all.find((field) => field.type === "checkbox"),
    notes: all.filter((field) => field.type === "rich_text"),
    labels: all.filter((field) => field.type === "select" || field.type === "multi_select"),
  };
}

const pageRow = z.object({
  object: z.literal("page"),
  id: z.string(),
  in_trash: z.boolean().optional(),
  properties: z.record(z.string(), z.record(z.string(), z.unknown())),
});
const named = z.object({ name: z.string() });
const dateValue = z.object({ start: z.string(), end: z.string().nullable().optional() }).nullable().catch(null);

export interface NotionRow {
  externalId: string;
  title: string;
  dueAt: string | null;
  goal: string;
  labels: string[];
}

export function externalId(pageId: string): string {
  return `notion:${pageId}`;
}

function dueAt(value: unknown, timeZone: string): string | null {
  const date = dateValue.parse(value);
  const text = date ? (date.end ?? date.start) : null;
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(atLocal(text, 23 * 60 + 59, timeZone)).toISOString();
  const epoch = Date.parse(text);
  return Number.isNaN(epoch) ? null : new Date(epoch).toISOString();
}

function labelsOf(value: Record<string, unknown> | undefined): string[] {
  if (!value) return [];
  if (value.type === "select") {
    const entry = named.nullable().catch(null).parse(value.select);
    return entry ? [entry.name] : [];
  }
  return z.array(named).catch([]).parse(value.multi_select).map((entry) => entry.name);
}

/** 完了した行・ゴミ箱の行・題名のない行を除き、題名・締切・説明・ラベルを取り出す。 */
export function rowFromPage(page: unknown, fields: Fields, timeZone: string): NotionRow | null {
  const parsed = pageRow.safeParse(page);
  if (!parsed.success || parsed.data.in_trash === true) return null;
  const byId = new Map(Object.values(parsed.data.properties).map((value) => [value.id, value]));
  const status = fields.status ? byId.get(fields.status.id) : undefined;
  if (status && fields.completed.has(named.nullable().catch(null).parse(status.status)?.name ?? "")) return null;
  const checkbox = fields.checkbox ? byId.get(fields.checkbox.id) : undefined;
  if (checkbox?.checkbox === true) return null;
  const title = plain(byId.get(fields.title.id)?.title).slice(0, 120);
  if (!title) return null;
  const notes = fields.notes
    .map((field) => plain(byId.get(field.id)?.rich_text))
    .filter(Boolean);
  return {
    externalId: externalId(parsed.data.id),
    title,
    dueAt: fields.due ? dueAt(byId.get(fields.due.id)?.date, timeZone) : null,
    goal: notes.join(" / ").slice(0, 200),
    labels: [...new Set(fields.labels.flatMap((field) => labelsOf(byId.get(field.id))))].slice(0, 8),
  };
}

export async function openRows(token: string, dataSourceId: string, timeZone: string): Promise<NotionRow[]> {
  const id = encodeURIComponent(dataSourceId);
  const fields = selectFields(schema.parse(await call(token, `/data_sources/${id}`, { method: "GET" })).properties);
  const wanted = [fields.title, fields.due, fields.status, fields.checkbox, ...fields.notes, ...fields.labels]
    .flatMap((field) => (field ? [field.id] : []));
  const query = new URLSearchParams(wanted.map((value) => ["filter_properties", value])).toString();
  const filter = fields.checkbox ? { property: fields.checkbox.name, checkbox: { equals: false } } : undefined;
  const pages = await allResults((cursor) => call(token, `/data_sources/${id}/query?${query}`, {
    method: "POST",
    body: {
      page_size: 100,
      result_type: "page",
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      ...(filter ? { filter } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    },
  }));
  return pages.flatMap((page) => rowFromPage(page, fields, timeZone) ?? []);
}
