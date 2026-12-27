import { z } from "zod";
import { HttpError } from "../http";
import {
  blockExternalId, firstDateMention, listDatabasesRaw, listPage, notionCall, openRowsDetailed, parentSchema, plain,
  type NotionDatabase, type NotionRow, type NotionSource,
} from "./notion";

const MAX_PAGE_SEARCH_PAGES = 3;
const MAX_STANDALONE_PAGES = 30;
const MAX_BLOCK_REQUESTS_PER_PAGE = 10;
const MAX_BLOCK_DEPTH = 3;
const MAX_TODOS_PER_PAGE = 100;
const MAX_CANDIDATE_DATABASES = 5;
const MAX_CANDIDATE_PAGES = 10;
const MAX_CANDIDATE_REQUESTS = 24;
const NON_DESCEND_BLOCK_TYPES = new Set(["child_page", "child_database", "link_to_page"]);

const searchPage = z.object({
  object: z.literal("page"),
  id: z.string(),
  in_trash: z.boolean().optional(),
  archived: z.boolean().optional(),
  parent: parentSchema,
  properties: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

const blockObject = z.object({
  id: z.string(),
  type: z.string(),
  has_children: z.boolean().optional(),
  in_trash: z.boolean().optional(),
  archived: z.boolean().optional(),
  to_do: z.object({
    rich_text: z.unknown(),
    checked: z.boolean().optional(),
  }).optional(),
});

function pageTitleFromProperties(properties: Record<string, Record<string, unknown>> | undefined): string {
  if (!properties) return "";
  for (const prop of Object.values(properties)) {
    if (prop.type === "title" || prop.id === "title") {
      return plain(prop.title);
    }
  }
  return "";
}

async function listStandalonePages(
  token: string,
  sharedDataSourceIds: Set<string>,
  sharedDatabaseIds: Set<string>,
): Promise<NotionDatabase[]> {
  const pages: NotionDatabase[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGE_SEARCH_PAGES && pages.length < MAX_STANDALONE_PAGES; page++) {
    const body = listPage.parse(await notionCall(token, "/search", {
      method: "POST",
      body: {
        filter: { property: "object", value: "page" },
        sort: { direction: "descending", timestamp: "last_edited_time" },
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      },
    }));
    for (const row of body.results) {
      if (pages.length >= MAX_STANDALONE_PAGES) break;
      const parsed = searchPage.safeParse(row);
      if (!parsed.success || parsed.data.in_trash === true || parsed.data.archived === true) continue;
      if (seenIds.has(parsed.data.id)) continue;
      const parent = parsed.data.parent;
      if (parent?.type === "data_source_id" && parent.data_source_id && sharedDataSourceIds.has(parent.data_source_id)) continue;
      if (parent?.type === "database_id" && parent.database_id && sharedDatabaseIds.has(parent.database_id)) continue;
      seenIds.add(parsed.data.id);
      pages.push({ id: parsed.data.id, title: pageTitleFromProperties(parsed.data.properties) });
    }
    if (!body.has_more || !body.next_cursor || seenCursors.has(body.next_cursor)) break;
    seenCursors.add(body.next_cursor);
    cursor = body.next_cursor;
  }
  return pages;
}

export async function listSources(token: string): Promise<NotionSource[]> {
  const databases = await listDatabasesRaw(token);
  const sharedDataSourceIds = new Set(databases.map((entry) => entry.id));
  const sharedDatabaseIds = new Set(databases.flatMap((entry) => (entry.parentDatabaseId ? [entry.parentDatabaseId] : [])));
  const pages = await listStandalonePages(token, sharedDataSourceIds, sharedDatabaseIds);
  return [
    ...databases.map(({ id, title }): NotionSource => ({ id, title, kind: "database" })),
    ...pages.map(({ id, title }): NotionSource => ({ id, title, kind: "page" })),
  ];
}

export interface PageTodoResult {
  rows: NotionRow[];
  truncated: boolean;
  requestsUsed: number;
}

export async function openPageTodos(
  token: string,
  pageId: string,
  timeZone: string,
  options?: { pageTitle?: string; maxRequests?: number },
): Promise<PageTodoResult> {
  const maxRequests = Math.max(1, options?.maxRequests ?? MAX_BLOCK_REQUESTS_PER_PAGE);
  let requestsUsed = 0;
  let pageTitle = options?.pageTitle;
  if (pageTitle === undefined) {
    requestsUsed += 1;
    const rawPage = searchPage.safeParse(await notionCall(token, `/pages/${encodeURIComponent(pageId)}`, { method: "GET" }));
    if (!rawPage.success || rawPage.data.in_trash === true || rawPage.data.archived === true) {
      return { rows: [], truncated: false, requestsUsed };
    }
    pageTitle = pageTitleFromProperties(rawPage.data.properties);
  }

  const rows: NotionRow[] = [];
  const queue: { blockId: string; depth: number }[] = [{ blockId: pageId, depth: 0 }];
  const visited = new Set<string>([pageId]);

  while (queue.length > 0 && rows.length < MAX_TODOS_PER_PAGE) {
    const current = queue.shift();
    if (!current) break;
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (;;) {
      if (requestsUsed >= maxRequests) {
        return { rows, truncated: true, requestsUsed };
      }
      requestsUsed += 1;
      const params = new URLSearchParams({ page_size: "100", ...(cursor ? { start_cursor: cursor } : {}) }).toString();
      const body = listPage.parse(await notionCall(token, `/blocks/${encodeURIComponent(current.blockId)}/children?${params}`, {
        method: "GET",
      }));

      for (const item of body.results) {
        const parsed = blockObject.safeParse(item);
        if (!parsed.success || parsed.data.in_trash === true || parsed.data.archived === true) continue;
        const block = parsed.data;
        const isCheckedTodo = block.type === "to_do" && block.to_do?.checked === true;
        if (block.type === "to_do" && block.to_do && !isCheckedTodo) {
          const title = plain(block.to_do.rich_text).slice(0, 120);
          if (title) {
            if (rows.length >= MAX_TODOS_PER_PAGE) {
              return { rows, truncated: true, requestsUsed };
            }
            rows.push({
              externalId: blockExternalId(block.id),
              title,
              dueAt: firstDateMention(block.to_do.rich_text, timeZone),
              goal: "",
              labels: [],
              sourceType: "page",
              sourceId: pageId,
              sourceTitle: pageTitle,
            });
          }
        }
        if (
          block.has_children === true
          && !isCheckedTodo
          && !NON_DESCEND_BLOCK_TYPES.has(block.type)
          && current.depth + 1 < MAX_BLOCK_DEPTH
          && !visited.has(block.id)
        ) {
          visited.add(block.id);
          queue.push({ blockId: block.id, depth: current.depth + 1 });
        }
      }

      if (!body.has_more || !body.next_cursor || seenCursors.has(body.next_cursor)) break;
      seenCursors.add(body.next_cursor);
      cursor = body.next_cursor;
    }
  }

  return { rows, truncated: queue.length > 0, requestsUsed };
}

export interface NotionCandidateBundle {
  sources: NotionSource[];
  rows: NotionRow[];
  truncated: boolean;
}

export async function openAllCandidates(token: string, timeZone: string): Promise<NotionCandidateBundle> {
  const sources = await listSources(token);
  const databases = sources.filter((source) => source.kind === "database");
  const pages = sources.filter((source) => source.kind === "page");
  const selectedDatabases = databases.slice(0, MAX_CANDIDATE_DATABASES);
  const selectedPages = pages.slice(0, MAX_CANDIDATE_PAGES);
  let truncated = databases.length > selectedDatabases.length || pages.length > selectedPages.length;
  let remainingRequests = MAX_CANDIDATE_REQUESTS;
  const seenExternalIds = new Set<string>();
  const rows: NotionRow[] = [];

  const singleDatabase = selectedDatabases.length === 1 && selectedPages.length === 0;
  for (const database of selectedDatabases) {
    if (remainingRequests < 2) {
      truncated = true;
      break;
    }
    const maxPages = singleDatabase ? Math.min(10, remainingRequests - 1) : 1;
    remainingRequests -= 2;
    try {
      const result = await openRowsDetailed(token, database.id, timeZone, { maxPages, sourceTitle: database.title });
      if (result.truncated) truncated = true;
      for (const row of result.rows) {
        if (!seenExternalIds.has(row.externalId)) {
          seenExternalIds.add(row.externalId);
          rows.push(row);
        }
      }
    } catch (error) {
      if (error instanceof HttpError && (error.status === 404 || error.status === 422)) continue;
      throw error;
    }
  }

  const singlePage = selectedDatabases.length === 0 && selectedPages.length === 1;
  for (const page of selectedPages) {
    if (remainingRequests <= 0) {
      truncated = true;
      break;
    }
    const perPageBudget = Math.min(singlePage ? MAX_BLOCK_REQUESTS_PER_PAGE : 3, remainingRequests);
    try {
      const result = await openPageTodos(token, page.id, timeZone, { pageTitle: page.title, maxRequests: perPageBudget });
      remainingRequests -= result.requestsUsed;
      if (result.truncated) truncated = true;
      for (const row of result.rows) {
        if (!seenExternalIds.has(row.externalId)) {
          seenExternalIds.add(row.externalId);
          rows.push(row);
        }
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) continue;
      throw error;
    }
  }

  return { sources, rows, truncated };
}
