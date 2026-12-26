import { atLocal } from "@felsmata/rhythm";
import { EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import type { Env } from "../env";
import { HttpError } from "../http";

/** 2026-12-01 から、データベースの中身は data source として読む。検索と行の読み出しは filter_properties がないと題名しか返さない。 */
export const NOTION_VERSION = "2026-12-01";
export const NOTION_CALLBACK_PATH = "/oauth/notion/callback";
const API = "https://api.notion.com/v1";
const STATE_AUDIENCE = "felsmata-notion-oauth";
const MAX_PAGES = 10;
const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_AFTER_SECONDS = 2;

export const tokenGrant = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullable().optional().transform((value) => (value && value.length > 0 ? value : null)),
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

const rateLimitBody = z.object({ additional_data: z.object({ retry_after: z.number().nonnegative() }).optional() });

async function retryAfterSeconds(response: Response): Promise<number | null> {
  const header = response.headers.get("Retry-After");
  if (header !== null) {
    const parsed = Number(header);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  const parsedBody = rateLimitBody.safeParse(await response.json().catch(() => null));
  return parsedBody.success ? (parsedBody.data.additional_data?.retry_after ?? null) : null;
}

function pause(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function notionCall(token: string, path: string, init: { method: "GET" | "POST"; body?: object }): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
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
    if (response.status === 429) {
      const waitSeconds = await retryAfterSeconds(response);
      if (attempt < MAX_RATE_LIMIT_RETRIES && waitSeconds !== null && waitSeconds <= MAX_RETRY_AFTER_SECONDS) {
        await pause(waitSeconds * 1000);
        continue;
      }
      throw new HttpError(429, "notion_rate_limited");
    }
    if (!response.ok) throw new HttpError(502, "notion_error");
    return response.json();
  }
}

export const dateValue = z.object({ start: z.string(), end: z.string().nullable().optional() }).nullable().catch(null);
const richTextItem = z.object({
  plain_text: z.string(),
  type: z.string().optional(),
  mention: z.object({ type: z.string(), date: dateValue.optional() }).optional(),
});
const richText = z.array(richTextItem).catch([]);
export const listPage = z.object({ results: z.array(z.unknown()), has_more: z.boolean(), next_cursor: z.string().nullable() });

export function plain(value: unknown): string {
  return richText.parse(value).map((run) => run.plain_text).join("").trim();
}

export function firstDateMention(value: unknown, timeZone: string): string | null {
  for (const run of richText.parse(value)) {
    if (run.type === "mention" && run.mention?.type === "date" && run.mention.date) {
      const parsed = dueAt(run.mention.date, timeZone);
      if (parsed) return parsed;
    }
  }
  return null;
}

async function allResults(
  read: (cursor: string | undefined) => Promise<unknown>,
  maxPages: number = MAX_PAGES,
): Promise<{ results: unknown[]; truncated: boolean }> {
  const results: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const body = listPage.parse(await read(cursor));
    results.push(...body.results);
    if (!body.has_more || !body.next_cursor || seen.has(body.next_cursor)) return { results, truncated: false };
    seen.add(body.next_cursor);
    cursor = body.next_cursor;
  }
  return { results, truncated: true };
}

export const parentSchema = z.object({
  type: z.string(),
  data_source_id: z.string().optional(),
  database_id: z.string().optional(),
}).optional();

const dataSource = z.object({
  object: z.literal("data_source"),
  id: z.string(),
  title: z.unknown(),
  in_trash: z.boolean().optional(),
  archived: z.boolean().optional(),
  parent: parentSchema,
});

export interface NotionDatabase { id: string; title: string }
export type NotionSourceKind = "database" | "page";
export interface NotionSource { id: string; title: string; kind: NotionSourceKind }

export interface DatabaseEntry extends NotionDatabase {
  parentDatabaseId?: string;
}

export async function listDatabasesRaw(token: string, maxPages: number = MAX_PAGES): Promise<DatabaseEntry[]> {
  const { results } = await allResults((cursor) => notionCall(token, "/search", {
    method: "POST",
    body: { filter: { property: "object", value: "data_source" }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
  }), maxPages);
  return results.flatMap((row) => {
    const parsed = dataSource.safeParse(row);
    if (!parsed.success || parsed.data.in_trash === true || parsed.data.archived === true) return [];
    return [{
      id: parsed.data.id,
      title: plain(parsed.data.title),
      parentDatabaseId: parsed.data.parent?.type === "database_id" ? parsed.data.parent.database_id : undefined,
    }];
  });
}

export async function listDatabases(token: string): Promise<NotionDatabase[]> {
  return (await listDatabasesRaw(token)).map(({ id, title }) => ({ id, title }));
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
const schema = z.object({ title: z.unknown().optional(), properties: z.record(z.string(), property) });
type Property = z.infer<typeof property> & { name: string };

interface Fields {
  title: Property;
  due?: Property;
  status?: Property;
  completedIds: Set<string>;
  completed: Set<string>;
  checkbox?: Property;
  statusSelect?: Property;
  notes: Property[];
  labels: Property[];
}

const DUE_NAME = /締切|締め切り|期限|期日|due|deadline/i;
const STATUS_NAME = /ステータス|状態|進捗|完了|status|state|progress/i;
const STATUS_SELECT_NAME = /^(?:ステータス|状態|進捗|status|state|progress)$/i;
const NOT_DONE_NAME = /未完了|incomplete|uncompleted|not[\s_-]?done/i;
const DONE_CHECKBOX_NAME = /(?:^|[\s_-])(?:done|completed?|finished)(?:$|[\s_?-])|完了|^済み?$/i;
const COMPLETE_GROUP_NAME = /^(?:complete|completed|done|完了)$/i;
const COMPLETE_OPTION_NAME = /^(?:完了|済み?|終了|提出済み?|done|completed?|finished)$/i;

function isDoneCheckbox(name: string): boolean {
  return !NOT_DONE_NAME.test(name) && DONE_CHECKBOX_NAME.test(name.trim());
}

function isCompleteOptionName(name: string): boolean {
  return !NOT_DONE_NAME.test(name) && COMPLETE_OPTION_NAME.test(name.trim());
}

export function selectFields(properties: Record<string, z.infer<typeof property>>): Fields {
  const all: Property[] = Object.entries(properties).map(([name, value]) => ({ ...value, name }));
  const title = all.find((field) => field.type === "title");
  if (!title) throw new HttpError(422, "notion_no_title");
  const dates = all.filter((field) => field.type === "date");
  const statuses = all.filter((field) => field.type === "status");
  const status = statuses.find((field) => STATUS_NAME.test(field.name)) ?? statuses[0];
  const options = status?.status?.options ?? [];
  const completeGroupIds = new Set(
    status?.status?.groups
      .filter((group) => COMPLETE_GROUP_NAME.test(group.name.trim()))
      .flatMap((group) => group.option_ids) ?? [],
  );
  const completedOptions = completeGroupIds.size > 0
    ? options.filter((entry) => completeGroupIds.has(entry.id))
    : options.filter((entry) => isCompleteOptionName(entry.name));
  const completedIds = completeGroupIds.size > 0
    ? completeGroupIds
    : new Set(completedOptions.map((entry) => entry.id));
  const completed = new Set(completedOptions.map((entry) => entry.name));
  const hasStatusCompletion = completed.size > 0 || completedIds.size > 0;
  const checkbox = hasStatusCompletion ? undefined : all.find((field) => field.type === "checkbox" && isDoneCheckbox(field.name));
  const statusSelect = hasStatusCompletion || checkbox
    ? undefined
    : all.find((field) => field.type === "select" && STATUS_SELECT_NAME.test(field.name.trim()));
  return {
    title,
    due: dates.find((field) => DUE_NAME.test(field.name)) ?? dates[0],
    status,
    completedIds,
    completed,
    checkbox,
    statusSelect,
    notes: all.filter((field) => field.type === "rich_text"),
    labels: all.filter((field) => field.type === "select" || field.type === "multi_select"),
  };
}

export function encodeFilterProperty(id: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(id));
  } catch {
    return encodeURIComponent(id);
  }
}

const pageRow = z.object({
  object: z.literal("page"),
  id: z.string(),
  in_trash: z.boolean().optional(),
  archived: z.boolean().optional(),
  properties: z.record(z.string(), z.record(z.string(), z.unknown())),
});
const named = z.object({ name: z.string() });
const statusValue = z.object({ id: z.string().optional(), name: z.string() });

export interface NotionRow {
  externalId: string;
  title: string;
  dueAt: string | null;
  goal: string;
  labels: string[];
  sourceType?: NotionSourceKind;
  sourceId?: string;
  sourceTitle?: string;
}

export function externalId(pageId: string): string {
  return `notion:${pageId}`;
}

export function blockExternalId(blockId: string): string {
  return `notion:block:${blockId}`;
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
export function rowFromPage(
  page: unknown,
  fields: Fields,
  timeZone: string,
  source?: { id: string; title: string },
): NotionRow | null {
  const parsed = pageRow.safeParse(page);
  if (!parsed.success || parsed.data.in_trash === true || parsed.data.archived === true) return null;
  const byId = new Map(Object.values(parsed.data.properties).map((value) => [value.id, value]));
  const readProperty = (field: Property | undefined) => (field ? (byId.get(field.id) ?? parsed.data.properties[field.name]) : undefined);
  const status = readProperty(fields.status);
  if (status) {
    const entry = statusValue.nullable().catch(null).parse(status.status);
    if (entry && ((entry.id !== undefined && fields.completedIds.has(entry.id)) || fields.completed.has(entry.name))) {
      return null;
    }
  }
  const checkbox = readProperty(fields.checkbox);
  if (checkbox?.checkbox === true) return null;
  const statusSelect = readProperty(fields.statusSelect);
  if (statusSelect) {
    const selected = named.nullable().catch(null).parse(statusSelect.select);
    if (selected && isCompleteOptionName(selected.name)) return null;
  }
  const title = plain(readProperty(fields.title)?.title).slice(0, 120);
  if (!title) return null;
  const notes = fields.notes
    .map((field) => plain(readProperty(field)?.rich_text))
    .filter(Boolean);
  return {
    externalId: externalId(parsed.data.id),
    title,
    dueAt: fields.due ? dueAt(readProperty(fields.due)?.date, timeZone) : null,
    goal: notes.join(" / ").slice(0, 200),
    labels: [...new Set(fields.labels.flatMap((field) => labelsOf(readProperty(field))))].slice(0, 8),
    ...(source ? { sourceType: "database" as const, sourceId: source.id, sourceTitle: source.title } : {}),
  };
}

export interface DatabaseRowResult {
  rows: NotionRow[];
  truncated: boolean;
}

export async function openRowsDetailed(
  token: string,
  dataSourceId: string,
  timeZone: string,
  options?: { maxPages?: number; sourceTitle?: string },
): Promise<DatabaseRowResult> {
  const id = encodeURIComponent(dataSourceId);
  const parsedSchema = schema.parse(await notionCall(token, `/data_sources/${id}`, { method: "GET" }));
  const fields = selectFields(parsedSchema.properties);
  const sourceTitle = options?.sourceTitle || plain(parsedSchema.title);
  const wanted = [...new Set(
    [fields.title, fields.due, fields.status, fields.checkbox, fields.statusSelect, ...fields.notes, ...fields.labels]
      .flatMap((field) => (field ? [field.id] : [])),
  )];
  const query = wanted.map((value) => `filter_properties=${encodeFilterProperty(value)}`).join("&");
  const filter = fields.checkbox ? { property: fields.checkbox.name, checkbox: { equals: false } } : undefined;
  const { results: pages, truncated } = await allResults((cursor) => notionCall(token, `/data_sources/${id}/query?${query}`, {
    method: "POST",
    body: {
      page_size: 100,
      result_type: "page",
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      ...(filter ? { filter } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    },
  }), options?.maxPages ?? MAX_PAGES);
  const source = { id: dataSourceId, title: sourceTitle };
  return { rows: pages.flatMap((page) => rowFromPage(page, fields, timeZone, source) ?? []), truncated };
}

export async function openRows(
  token: string,
  dataSourceId: string,
  timeZone: string,
  options?: { maxPages?: number; sourceTitle?: string },
): Promise<NotionRow[]> {
  return (await openRowsDetailed(token, dataSourceId, timeZone, options)).rows;
}
