import type { MiddlewareHandler } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import type { Env } from "../../src/env";
import { app } from "../../src/index";

const userId = "a0e1c50e-3d82-4004-af0a-6507d10dbb39";
const dataSourceId = "248104cd-477e-80af-bc30-000bd28de8f9";
const pageId = "359215de-588f-91be-cd41-111ce39ef9a0";
const otherPageId = "46a326ef-699a-a2cf-de52-222df4a0f0b1";
const env = { TIME_ZONE: "Asia/Tokyo", NOTION_CLIENT_ID: "client-id", NOTION_CLIENT_SECRET: "client-secret" } as Env;
const tokensURL = "https://example.test/rest/v1/fm_notion_tokens";
const tasksURL = "https://example.test/rest/v1/fm_tasks";

vi.mock("../../src/auth", () => ({
  requireUser: (async (c, next) => {
    c.set("user", { userId, accessToken: "" });
    c.set("db", new Db("https://example.test", ""));
    await next();
  }) satisfies MiddlewareHandler<AppEnv>,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

type Handler = (url: URL, init: RequestInit, body: unknown) => Response | undefined;
interface Call { url: URL; init: RequestInit; body: unknown }

function stubFetch(...handlers: Handler[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn((input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    for (const handler of handlers) {
      const response = handler(url, init, body);
      if (response) return Promise.resolve(response);
    }
    return Promise.resolve(new Response(`unexpected ${url.href}`, { status: 500 }));
  }));
  return calls;
}

const savedToken: Handler = (url, init) => (
  url.href.startsWith(tokensURL) && init.method === "GET"
    ? Response.json([{ access_token: "access-1", refresh_token: "refresh-1", workspace_name: "研究室" }])
    : undefined
);

const imported = (ids: string[]): Handler => (url) => (
  url.href.startsWith(tasksURL) ? Response.json(ids.map((id) => ({ external_id: id }))) : undefined
);

function request(path: string) {
  return app.request(path, {}, env);
}

function todoBlock(id: string, text: string, options?: { checked?: boolean; hasChildren?: boolean; inTrash?: boolean; dueDate?: string }) {
  const richText: unknown[] = [{ plain_text: text, type: "text" }];
  if (options?.dueDate) {
    richText.push({
      plain_text: ` @${options.dueDate}`,
      type: "mention",
      mention: { type: "date", date: { start: options.dueDate, end: null } },
    });
  }
  return {
    id,
    type: "to_do",
    has_children: options?.hasChildren ?? false,
    in_trash: options?.inTrash ?? false,
    to_do: { rich_text: richText, checked: options?.checked ?? false },
  };
}

describe("Notion の共有元とページ本文", () => {
  it("共有されたデータベースと単独ページを一覧し、共有済みデータベースの行ページは省く", async () => {
    stubFetch(savedToken, (url, _init, body) => {
      if (url.href !== "https://api.notion.com/v1/search") return undefined;
      const filterValue = (body as { filter?: { value?: string } }).filter?.value;
      if (filterValue === "data_source") {
        return Response.json({
          results: [{
            object: "data_source",
            id: dataSourceId,
            title: [{ plain_text: "授業の課題" }],
            parent: { type: "database_id", database_id: "db-parent-1" },
          }],
          has_more: false,
          next_cursor: null,
        });
      }
      return Response.json({
        results: [
          {
            object: "page",
            id: pageId,
            parent: { type: "workspace", workspace: true },
            properties: { title: { id: "title", type: "title", title: [{ plain_text: "ゼミ議事録" }] } },
          },
          {
            object: "page",
            id: "row-in-shared-ds",
            parent: { type: "data_source_id", data_source_id: dataSourceId },
            properties: { 名前: { id: "title", type: "title", title: [{ plain_text: "行ページ" }] } },
          },
          {
            object: "page",
            id: "row-in-shared-db",
            parent: { type: "database_id", database_id: "db-parent-1" },
            properties: { 名前: { id: "title", type: "title", title: [{ plain_text: "旧親の行ページ" }] } },
          },
          {
            object: "page",
            id: otherPageId,
            parent: { type: "data_source_id", data_source_id: "unshared-ds" },
            properties: { 名前: { id: "title", type: "title", title: [{ plain_text: "単体共有の議事録" }] } },
          },
          {
            object: "page",
            id: "trashed-page",
            in_trash: true,
            parent: { type: "workspace", workspace: true },
            properties: { title: { id: "title", type: "title", title: [{ plain_text: "ゴミ箱" }] } },
          },
        ],
        has_more: false,
        next_cursor: null,
      });
    });

    const response = await request("/v1/notion/sources");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      sources: [
        { id: dataSourceId, title: "授業の課題", kind: "database" },
        { id: pageId, title: "ゼミ議事録", kind: "page" },
        { id: otherPageId, title: "単体共有の議事録", kind: "page" },
      ],
    });
  });

  it("ページ本文の未チェック to_do をネスト・ページングを含めて読み、出どころと取り込み済み除外を守る", async () => {
    const calls = stubFetch(savedToken, imported(["notion:block:b-imported"]), (url) => {
      if (url.pathname === `/v1/pages/${pageId}`) {
        return Response.json({
          object: "page",
          id: pageId,
          properties: { title: { id: "title", type: "title", title: [{ plain_text: "ゼミ議事録" }] } },
        });
      }
      if (url.pathname === `/v1/blocks/${pageId}/children`) {
        const cursor = url.searchParams.get("start_cursor");
        if (!cursor) {
          return Response.json({
            results: [
              todoBlock("b-1", "資料を送る", { dueDate: "2026-12-22" }),
              todoBlock("b-done", "終わった作業", { checked: true, hasChildren: true }),
              todoBlock("b-imported", "すでに取り込み済み"),
              todoBlock("b-blank", "   "),
              todoBlock("b-trash", "消した作業", { inTrash: true }),
              { id: "toggle-1", type: "toggle", has_children: true },
              { id: "subpage-1", type: "child_page", has_children: true },
            ],
            has_more: true,
            next_cursor: "c-2",
          });
        }
        return Response.json({
          results: [todoBlock("b-2", "会場を予約する")],
          has_more: false,
          next_cursor: null,
        });
      }
      if (url.pathname === "/v1/blocks/toggle-1/children") {
        return Response.json({
          results: [todoBlock("b-nested", "参考文献をまとめる")],
          has_more: false,
          next_cursor: null,
        });
      }
      return undefined;
    });

    const response = await request(`/v1/notion/pages/${pageId}/rows`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      rows: [
        {
          externalId: "notion:block:b-1",
          title: "資料を送る @2026-12-22",
          dueAt: "2026-12-22T14:59:00.000Z",
          goal: "",
          labels: [],
          sourceType: "page",
          sourceId: pageId,
          sourceTitle: "ゼミ議事録",
        },
        {
          externalId: "notion:block:b-2",
          title: "会場を予約する",
          dueAt: null,
          goal: "",
          labels: [],
          sourceType: "page",
          sourceId: pageId,
          sourceTitle: "ゼミ議事録",
        },
        {
          externalId: "notion:block:b-nested",
          title: "参考文献をまとめる",
          dueAt: null,
          goal: "",
          labels: [],
          sourceType: "page",
          sourceId: pageId,
          sourceTitle: "ゼミ議事録",
        },
      ],
      truncated: false,
    });
    expect(calls.some((call) => call.url.pathname.includes("subpage-1"))).toBe(false);
    expect(calls.some((call) => call.url.pathname.includes("b-done"))).toBe(false);
  });

  it("ページ本文のブロック読み取りが上限に達したら打ち切り、truncated を返す", async () => {
    let blockCalls = 0;
    stubFetch(savedToken, imported([]), (url) => {
      if (url.pathname === `/v1/pages/${pageId}`) {
        return Response.json({
          object: "page",
          id: pageId,
          properties: { title: { id: "title", type: "title", title: [{ plain_text: "長いメモ" }] } },
        });
      }
      if (url.pathname.startsWith("/v1/blocks/")) {
        blockCalls += 1;
        return Response.json({
          results: [todoBlock(`b-${String(blockCalls)}`, `作業 ${String(blockCalls)}`)],
          has_more: true,
          next_cursor: `next-${String(blockCalls)}`,
        });
      }
      return undefined;
    });

    const response = await request(`/v1/notion/pages/${pageId}/rows`);
    expect(response.status).toBe(200);
    const body: { rows: { title: string }[]; truncated: boolean } = await response.json();
    expect(body.truncated).toBe(true);
    expect(blockCalls).toBe(9);
    expect(body.rows).toHaveLength(9);
  });

  it("候補まとめ読みでデータベースとページの両方を返し、壊れたデータベースを飛ばして続ける", async () => {
    const brokenDbId = "57b437f0-7aab-b3d0-ef63-333e05b1a1c2";
    stubFetch(savedToken, imported([]), (url, init, body) => {
      if (url.href === "https://api.notion.com/v1/search") {
        const filterValue = (body as { filter?: { value?: string } }).filter?.value;
        if (filterValue === "data_source") {
          return Response.json({
            results: [
              { object: "data_source", id: brokenDbId, title: [{ plain_text: "題名なし" }] },
              { object: "data_source", id: dataSourceId, title: [{ plain_text: "授業の課題" }] },
            ],
            has_more: false,
            next_cursor: null,
          });
        }
        return Response.json({
          results: [{
            object: "page",
            id: pageId,
            parent: { type: "workspace", workspace: true },
            properties: { title: { id: "title", type: "title", title: [{ plain_text: "今週のメモ" }] } },
          }],
          has_more: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/data_sources/${brokenDbId}` && init.method === "GET") {
        return Response.json({ properties: { 備考: { id: "n", type: "rich_text" } } });
      }
      if (url.pathname === `/v1/data_sources/${dataSourceId}` && init.method === "GET") {
        return Response.json({ title: [{ plain_text: "授業の課題" }], properties: { 名前: { id: "title", type: "title" } } });
      }
      if (url.pathname === `/v1/data_sources/${dataSourceId}/query`) {
        return Response.json({
          results: [{ object: "page", id: "p-db", properties: { 名前: { id: "title", type: "title", title: [{ plain_text: "演習レポート" }] } } }],
          has_more: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/blocks/${pageId}/children`) {
        return Response.json({
          results: [todoBlock("b-page", "研究室の鍵を返す")],
          has_more: false,
          next_cursor: null,
        });
      }
      return undefined;
    });

    const response = await request("/v1/notion/candidates");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      sources: [
        { id: brokenDbId, title: "題名なし", kind: "database" },
        { id: dataSourceId, title: "授業の課題", kind: "database" },
        { id: pageId, title: "今週のメモ", kind: "page" },
      ],
      rows: [
        {
          externalId: "notion:p-db",
          title: "演習レポート",
          dueAt: null,
          goal: "",
          labels: [],
          sourceType: "database",
          sourceId: dataSourceId,
          sourceTitle: "授業の課題",
        },
        {
          externalId: "notion:block:b-page",
          title: "研究室の鍵を返す",
          dueAt: null,
          goal: "",
          labels: [],
          sourceType: "page",
          sourceId: pageId,
          sourceTitle: "今週のメモ",
        },
      ],
      truncated: false,
    });
  });

  it("ページの ID の形でなければ Notion を呼ばない", async () => {
    const calls = stubFetch(savedToken);
    const response = await request("/v1/notion/pages/..%2Fusers/rows");
    expect(response.status).toBe(400);
    expect(calls.filter((call) => call.url.hostname === "api.notion.com")).toHaveLength(0);
  });
});
