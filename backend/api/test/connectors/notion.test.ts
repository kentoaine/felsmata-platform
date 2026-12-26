import type { MiddlewareHandler } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import type { Env } from "../../src/env";
import { app } from "../../src/index";
import { NOTION_VERSION } from "../../src/connectors/notion";

const userId = "a0e1c50e-3d82-4004-af0a-6507d10dbb39";
const otherUser = "b0e1c50e-3d82-4004-af0a-6507d10dbb39";
const dataSourceId = "248104cd-477e-80af-bc30-000bd28de8f9";
const env = { TIME_ZONE: "Asia/Tokyo", NOTION_CLIENT_ID: "client-id", NOTION_CLIENT_SECRET: "client-secret" } as Env;
const tokensURL = "https://example.test/rest/v1/fm_notion_tokens";
const tasksURL = "https://example.test/rest/v1/fm_tasks";
let currentUser = userId;

vi.mock("../../src/auth", () => ({
  requireUser: (async (c, next) => {
    c.set("user", { userId: currentUser, accessToken: "" });
    c.set("db", new Db("https://example.test", ""));
    await next();
  }) satisfies MiddlewareHandler<AppEnv>,
}));

afterEach(() => {
  currentUser = userId;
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

const savedToken = (refresh: string | null = "refresh-1"): Handler => (url, init) =>
  url.href.startsWith(tokensURL) && init.method === "GET"
    ? Response.json([{ access_token: "access-1", refresh_token: refresh, workspace_name: "研究室" }])
    : undefined;

const imported = (ids: string[]): Handler => (url) =>
  url.href.startsWith(tasksURL) ? Response.json(ids.map((id) => ({ external_id: id }))) : undefined;

function request(path: string, init: RequestInit = {}, bindings: Env = env) {
  return app.request(path, init, bindings);
}

function post(path: string, body?: object) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function authorize(): Promise<URL> {
  const response = await post("/v1/notion/authorize");
  expect(response.status).toBe(200);
  const body: { url: string } = await response.json();
  return new URL(body.url);
}

describe("Notion の接続", () => {
  it("値が未設定なら入口を閉じ、未設定と分かるエラーを返す", async () => {
    stubFetch();
    const status = await request("/v1/notion", {}, { TIME_ZONE: "Asia/Tokyo" } as Env);
    expect(await status.json()).toEqual({ configured: false, connected: false, workspaceName: null });
    const response = await request("/v1/notion/authorize", { method: "POST" }, { TIME_ZONE: "Asia/Tokyo" } as Env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "notion_not_configured" });
  });

  it("接続状態にトークンを出さない", async () => {
    stubFetch((url) => url.href.startsWith(tokensURL) ? Response.json([{ workspace_name: "研究室" }]) : undefined);
    const response = await request("/v1/notion");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ configured: true, connected: true, workspaceName: "研究室" });
    expect(text).not.toContain("access");
  });

  it("認可 URL は Notion の公開インテグレーションの形で、state は毎回変わる", async () => {
    const first = await authorize();
    const second = await authorize();
    expect(first.origin + first.pathname).toBe("https://api.notion.com/v1/oauth/authorize");
    expect(first.searchParams.get("client_id")).toBe("client-id");
    expect(first.searchParams.get("owner")).toBe("user");
    expect(first.searchParams.get("response_type")).toBe("code");
    expect(first.searchParams.get("redirect_uri")).toBe("http://localhost/oauth/notion/callback");
    expect(first.searchParams.get("state")).not.toBe(second.searchParams.get("state"));
    expect(first.searchParams.get("state")).not.toContain(userId);
  });

  it("戻り先は state を確かめて、code と state をアプリに渡す", async () => {
    const state = (await authorize()).searchParams.get("state") ?? "";
    const response = await request(`/oauth/notion/callback?code=c-1&state=${encodeURIComponent(state)}`);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.protocol).toBe("felsmata:");
    expect(location.searchParams.get("code")).toBe("c-1");
    expect(location.searchParams.get("state")).toBe(state);

    const denied = await request(`/oauth/notion/callback?error=access_denied&state=${encodeURIComponent(state)}`);
    expect(new URL(denied.headers.get("Location") ?? "").searchParams.get("error")).toBe("denied");

    const forged = await request("/oauth/notion/callback?code=c-1&state=forged");
    expect(forged.status).toBe(400);
  });

  it("コードを交換してトークンを保存し、応答にはトークンを出さない", async () => {
    const state = (await authorize()).searchParams.get("state") ?? "";
    const calls = stubFetch(
      (url) => url.href === "https://api.notion.com/v1/oauth/token"
        ? Response.json({ access_token: "access-1", refresh_token: "refresh-1", bot_id: "bot", workspace_name: "研究室", token_type: "bearer" })
        : undefined,
      (url, init) => url.href.startsWith(tokensURL) && init.method === "POST" ? Response.json([{ user_id: userId }]) : undefined,
    );
    const response = await post("/v1/notion/connect", { code: "c-1", state });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("access-1");
    const exchange = calls[0];
    expect(exchange?.body).toEqual({ grant_type: "authorization_code", code: "c-1", redirect_uri: "http://localhost/oauth/notion/callback" });
    const headers = new Headers(exchange?.init.headers);
    expect(headers.get("Authorization")).toBe(`Basic ${btoa("client-id:client-secret")}`);
    expect(headers.get("Notion-Version")).toBe(NOTION_VERSION);
    expect(calls[1]?.body).toMatchObject({ access_token: "access-1", refresh_token: "refresh-1", bot_id: "bot", workspace_name: "研究室" });
  });

  it("refresh_token のキーが無い応答でも接続できる", async () => {
    const state = (await authorize()).searchParams.get("state") ?? "";
    const calls = stubFetch(
      (url) => url.href === "https://api.notion.com/v1/oauth/token"
        ? Response.json({ access_token: "access-1", bot_id: "bot", workspace_name: "研究室", token_type: "bearer" })
        : undefined,
      (url, init) => url.href.startsWith(tokensURL) && init.method === "POST" ? Response.json([{ user_id: userId }]) : undefined,
    );
    const response = await post("/v1/notion/connect", { code: "c-1", state });
    expect(response.status).toBe(200);
    expect(calls[1]?.body).toMatchObject({ access_token: "access-1", refresh_token: null, bot_id: "bot" });
  });

  it("別の利用者に発行した state では接続できない", async () => {
    currentUser = otherUser;
    const state = (await authorize()).searchParams.get("state") ?? "";
    currentUser = userId;
    const calls = stubFetch();
    const response = await post("/v1/notion/connect", { code: "c-1", state });
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("接続解除は Notion 側も取り消してから行を消す", async () => {
    const calls = stubFetch(
      savedToken(),
      (url) => url.href === "https://api.notion.com/v1/oauth/revoke" ? Response.json({ request_id: "r" }) : undefined,
      (url, init) => url.href.startsWith(tokensURL) && init.method === "DELETE" ? new Response(null, { status: 204 }) : undefined,
    );
    const response = await request("/v1/notion", { method: "DELETE" });
    expect(response.status).toBe(204);
    expect(calls.map((call) => call.init.method)).toEqual(["GET", "POST", "DELETE"]);
    expect(calls[1]?.body).toEqual({ token: "access-1" });
  });
});

describe("Notion のデータベース", () => {
  it("data source を検索し、次のページまで読む", async () => {
    const calls = stubFetch(savedToken(), (url, _init, body) => {
      if (url.href !== "https://api.notion.com/v1/search") return undefined;
      return (body as { start_cursor?: string }).start_cursor
        ? Response.json({ results: [{ object: "data_source", id: "ds-2", title: [{ plain_text: "研究" }] }], has_more: false, next_cursor: null })
        : Response.json({
          results: [
            { object: "data_source", id: "ds-1", title: [{ plain_text: "授業" }, { plain_text: "の課題" }] },
            { object: "data_source", id: "ds-x", title: [], in_trash: true },
          ],
          has_more: true, next_cursor: "cursor-2",
        });
    });
    const response = await request("/v1/notion/databases");
    expect(await response.json()).toEqual({ databases: [{ id: "ds-1", title: "授業の課題" }, { id: "ds-2", title: "研究" }] });
    const searches = calls.filter((call) => call.url.hostname === "api.notion.com");
    expect(searches.map((call) => call.body)).toEqual([
      { filter: { property: "object", value: "data_source" }, page_size: 100 },
      { filter: { property: "object", value: "data_source" }, page_size: 100, start_cursor: "cursor-2" },
    ]);
    expect(new Headers(searches[0]?.init.headers).get("Authorization")).toBe("Bearer access-1");
    expect(new Headers(searches[0]?.init.headers).get("Notion-Version")).toBe(NOTION_VERSION);
  });

  it("未接続なら 404 を返す", async () => {
    stubFetch((url) => url.href.startsWith(tokensURL) ? Response.json([]) : undefined);
    const response = await request("/v1/notion/databases");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "notion_not_connected" });
  });

  it("Notion が 401 を返したら更新用トークンで取り直して続ける", async () => {
    let attempts = 0;
    const calls = stubFetch(
      savedToken(),
      (url) => url.href === "https://api.notion.com/v1/oauth/token"
        ? Response.json({ access_token: "access-2", refresh_token: "refresh-2", bot_id: "bot", workspace_name: null })
        : undefined,
      (url, init) => url.href.startsWith(tokensURL) && init.method === "POST" ? Response.json([{ user_id: userId }]) : undefined,
      (url) => {
        if (url.href !== "https://api.notion.com/v1/search") return undefined;
        attempts += 1;
        return attempts === 1 ? new Response(null, { status: 401 }) : Response.json({ results: [], has_more: false, next_cursor: null });
      },
    );
    const response = await request("/v1/notion/databases");
    expect(response.status).toBe(200);
    expect(calls.find((call) => call.url.pathname === "/v1/oauth/token")?.body).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1" });
    expect(new Headers(calls.at(-1)?.init.headers).get("Authorization")).toBe("Bearer access-2");
  });

  it("更新用トークンがなく 401 なら、つなぎ直しを求める", async () => {
    stubFetch(savedToken(null), (url) => url.hostname === "api.notion.com" ? new Response(null, { status: 401 }) : undefined);
    const response = await request("/v1/notion/databases");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "notion_reauthorization_required" });
  });
});

const statusSchema = {
  title: [{ plain_text: "授業の課題" }],
  properties: {
    名前: { id: "title", type: "title" },
    締切: { id: "due", type: "date" },
    作成日: { id: "made", type: "date" },
    ステータス: {
      id: "st", type: "status",
      status: {
        options: [{ id: "o1", name: "未着手" }, { id: "o2", name: "進行中" }, { id: "o3", name: "提出済み" }],
        groups: [
          { name: "To-do", option_ids: ["o1"] },
          { name: "In progress", option_ids: ["o2"] },
          { name: "Complete", option_ids: ["o3"] },
        ],
      },
    },
    説明: { id: "desc", type: "rich_text" },
    科目: { id: "subj", type: "select" },
    タグ: { id: "tags", type: "multi_select" },
  },
};

function page(id: string, values: { title: string; status?: string; due?: string | null; note?: string; subject?: string; tags?: string[]; done?: boolean }) {
  return {
    object: "page",
    id,
    properties: {
      名前: { id: "title", type: "title", title: [{ plain_text: values.title }] },
      締切: { id: "due", type: "date", date: values.due ? { start: values.due, end: null } : null },
      ステータス: { id: "st", type: "status", status: values.status ? { name: values.status } : null },
      説明: { id: "desc", type: "rich_text", rich_text: values.note ? [{ plain_text: values.note }] : [] },
      科目: { id: "subj", type: "select", select: values.subject ? { name: values.subject } : null },
      タグ: { id: "tags", type: "multi_select", multi_select: (values.tags ?? []).map((name) => ({ name })) },
      完了: { id: "chk", type: "checkbox", checkbox: values.done ?? false },
    },
  };
}

function notionRows(schema: object, pages: unknown[][]): Handler {
  return (url, init, body) => {
    if (url.pathname === `/v1/data_sources/${dataSourceId}` && init.method === "GET") return Response.json(schema);
    if (url.pathname !== `/v1/data_sources/${dataSourceId}/query`) return undefined;
    const cursor = (body as { start_cursor?: string }).start_cursor;
    const index = cursor ? Number(cursor) : 0;
    const more = index + 1 < pages.length;
    return Response.json({ results: pages[index] ?? [], has_more: more, next_cursor: more ? String(index + 1) : null });
  };
}

describe("Notion の行", () => {
  it("未完了の行だけを、締切・説明・ラベルと一緒に全ページから読む", async () => {
    const calls = stubFetch(savedToken(), imported(["notion:p-imported"]), notionRows(statusSchema, [
      [
        page("p-1", { title: "統計の課題", status: "未着手", due: "2026-12-15", note: "第3章の演習", subject: "統計学", tags: ["授業", "提出"] }),
        page("p-done", { title: "終わった課題", status: "提出済み" }),
      ],
      [
        page("p-2", { title: "実験ノートの整理", due: "2026-12-12T10:00:00.000+09:00", subject: "研究" }),
        page("p-imported", { title: "取り込み済み", status: "進行中" }),
        page("p-empty", { title: "  " }),
      ],
    ]));
    const response = await request(`/v1/notion/databases/${dataSourceId}/rows`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      rows: [
        {
          externalId: "notion:p-1", title: "統計の課題", dueAt: "2026-12-15T14:59:00.000Z", goal: "第3章の演習",
          labels: ["統計学", "授業", "提出"], sourceType: "database", sourceId: dataSourceId, sourceTitle: "授業の課題",
        },
        {
          externalId: "notion:p-2", title: "実験ノートの整理", dueAt: "2026-12-12T01:00:00.000Z", goal: "",
          labels: ["研究"], sourceType: "database", sourceId: dataSourceId, sourceTitle: "授業の課題",
        },
      ],
    });
    const queries = calls.filter((call) => call.url.pathname.endsWith("/query"));
    expect(queries).toHaveLength(2);
    expect(queries[0]?.url.searchParams.getAll("filter_properties")).toEqual(["title", "due", "st", "desc", "subj", "tags"]);
    expect(queries[0]?.body).toMatchObject({ page_size: 100, result_type: "page" });
    expect(queries[0]?.body).not.toHaveProperty("filter");
    expect(queries[1]?.body).toMatchObject({ start_cursor: "1" });
  });

  it("status がなければ、checkbox が付いた行を完了として除く", async () => {
    const schema = { properties: { 名前: { id: "title", type: "title" }, 完了: { id: "chk", type: "checkbox" } } };
    const calls = stubFetch(savedToken(), imported([]), notionRows(schema, [[
      page("p-open", { title: "読む" }),
      page("p-done", { title: "済んだ", done: true }),
    ]]));
    const response = await request(`/v1/notion/databases/${dataSourceId}/rows`);
    const body: { rows: { title: string }[] } = await response.json();
    expect(body.rows.map((row) => row.title)).toEqual(["読む"]);
    expect(calls.find((call) => call.url.pathname.endsWith("/query"))?.body).toMatchObject({
      filter: { property: "完了", checkbox: { equals: false } },
    });
  });

  it("列 ID に % を含んでも filter_properties を二重エンコードしない", async () => {
    const encodedSchema = {
      title: [{ plain_text: "研究メモ" }],
      properties: {
        名前: { id: "title", type: "title" },
        締切: { id: "%3AUPp", type: "date" },
        メモ: { id: "f%5C%5C%3Ap", type: "rich_text" },
        タグ: { id: "a%25b", type: "multi_select" },
      },
    };
    const encodedPage = {
      object: "page",
      id: "p-encoded",
      properties: {
        名前: { id: "title", type: "title", title: [{ plain_text: "論文の下読み" }] },
        締切: { id: "%3AUPp", type: "date", date: { start: "2026-12-20", end: null } },
        メモ: { id: "f%5C%5C%3Ap", type: "rich_text", rich_text: [{ plain_text: "図2を確認" }] },
        タグ: { id: "a%25b", type: "multi_select", multi_select: [{ name: "研究" }] },
      },
    };
    const calls = stubFetch(savedToken(), imported([]), notionRows(encodedSchema, [[encodedPage]]));
    const response = await request(`/v1/notion/databases/${dataSourceId}/rows`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      rows: [{
        externalId: "notion:p-encoded", title: "論文の下読み", dueAt: "2026-12-20T14:59:00.000Z",
        goal: "図2を確認", labels: ["研究"], sourceType: "database", sourceId: dataSourceId, sourceTitle: "研究メモ",
      }],
    });
    const queryUrl = calls.find((call) => call.url.pathname.endsWith("/query"))?.url;
    expect(queryUrl?.search).toBe(
      "?filter_properties=title&filter_properties=%3AUPp&filter_properties=f%5C%5C%3Ap&filter_properties=a%25b",
    );
    expect(queryUrl?.search).not.toContain("%253A");
  });

  it("完了ではない名前の checkbox 列（重要・公開・未完了）で行を除外しない", async () => {
    const schema = {
      properties: {
        名前: { id: "title", type: "title" },
        重要: { id: "imp", type: "checkbox" },
        公開: { id: "pub", type: "checkbox" },
        未完了: { id: "todo", type: "checkbox" },
      },
    };
    const rows = [[{
      object: "page",
      id: "p-important",
      properties: {
        名前: { id: "title", type: "title", title: [{ plain_text: "発表スライド" }] },
        重要: { id: "imp", type: "checkbox", checkbox: true },
        公開: { id: "pub", type: "checkbox", checkbox: true },
        未完了: { id: "todo", type: "checkbox", checkbox: true },
      },
    }]];
    const calls = stubFetch(savedToken(), imported([]), notionRows(schema, rows));
    const response = await request(`/v1/notion/databases/${dataSourceId}/rows`);
    const body: { rows: { title: string }[] } = await response.json();
    expect(body.rows.map((row) => row.title)).toEqual(["発表スライド"]);
    expect(calls.find((call) => call.url.pathname.endsWith("/query"))?.body).not.toHaveProperty("filter");
  });

  it("status のグループ名が日本語の完了でも完了行を除き、判断できないグループ名なら除外しない", async () => {
    const localized = {
      properties: {
        名前: { id: "title", type: "title" },
        進捗: {
          id: "st", type: "status",
          status: {
            options: [{ id: "o1", name: "作業中" }, { id: "o2", name: "終わり" }],
            groups: [{ name: "進行中", option_ids: ["o1"] }, { name: "完了", option_ids: ["o2"] }],
          },
        },
      },
    };
    stubFetch(savedToken(), imported([]), notionRows(localized, [[
      page("p-1", { title: "残っている", status: "作業中" }),
      page("p-2", { title: "終わった", status: "終わり" }),
    ]]));
    const localizedRes: { rows: { title: string }[] } = await (await request(`/v1/notion/databases/${dataSourceId}/rows`)).json();
    expect(localizedRes.rows.map((row) => row.title)).toEqual(["残っている"]);

    const ambiguous = {
      properties: {
        名前: { id: "title", type: "title" },
        分類: {
          id: "st", type: "status",
          status: {
            options: [{ id: "o1", name: "案" }, { id: "o2", name: "確定" }],
            groups: [{ name: "A", option_ids: ["o1"] }, { name: "B", option_ids: ["o2"] }],
          },
        },
      },
    };
    stubFetch(savedToken(), imported([]), notionRows(ambiguous, [[
      page("p-1", { title: "案の項目", status: "案" }),
      page("p-2", { title: "確定の項目", status: "確定" }),
    ]]));
    const ambiguousRes: { rows: { title: string }[] } = await (await request(`/v1/notion/databases/${dataSourceId}/rows`)).json();
    expect(ambiguousRes.rows.map((row) => row.title)).toEqual(["案の項目", "確定の項目"]);
  });

  it("ステータス名の select 列で完了値だけを除き、一般の select 列は除外しない", async () => {
    const schema = {
      properties: {
        名前: { id: "title", type: "title" },
        ステータス: { id: "subj", type: "select" },
      },
    };
    stubFetch(savedToken(), imported([]), notionRows(schema, [[
      page("p-1", { title: "まだ途中", subject: "進行中" }),
      page("p-2", { title: "すでに済んだ", subject: "完了" }),
    ]]));
    const res: { rows: { title: string }[] } = await (await request(`/v1/notion/databases/${dataSourceId}/rows`)).json();
    expect(res.rows.map((row) => row.title)).toEqual(["まだ途中"]);
  });

  it("429 は短い Retry-After なら再試行し、長ければ 429 を返す", async () => {
    let attempts = 0;
    stubFetch(savedToken(), (url) => {
      if (url.href !== "https://api.notion.com/v1/search") return undefined;
      attempts += 1;
      if (attempts === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
      return Response.json({ results: [], has_more: false, next_cursor: null });
    });
    expect((await request("/v1/notion/databases")).status).toBe(200);
    expect(attempts).toBe(2);

    stubFetch(savedToken(), (url) => (
      url.href === "https://api.notion.com/v1/search"
        ? new Response(null, { status: 429, headers: { "Retry-After": "30" } })
        : undefined
    ));
    const limited = await request("/v1/notion/databases");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "notion_rate_limited" });
  });

  it("データベースの ID の形でなければ Notion を呼ばない", async () => {
    const calls = stubFetch(savedToken());
    const response = await request("/v1/notion/databases/..%2Fusers/rows");
    expect(response.status).toBe(400);
    expect(calls.filter((call) => call.url.hostname === "api.notion.com")).toHaveLength(0);
  });
});

describe("Notion の行の取り込み", () => {
  it("取り込み元の ID と説明をタスクに保存し、同じ行の二重登録は 409 になる", async () => {
    const saved = new Set<string>();
    const calls = stubFetch((url, init, body) => {
      if (url.href.startsWith(tasksURL) && init.method === "POST") {
        const externalId = (body as { external_id: string | null }).external_id;
        if (externalId && saved.has(externalId)) return new Response(null, { status: 409 });
        if (externalId) saved.add(externalId);
        return Response.json([{
          id: "5f0c2b8e-7a1d-4c3e-9b2a-1d2e3f4a5b6c", user_id: userId, category_id: null, title: "統計の課題", goal: "第3章の演習",
          due_at: null, load: "normal", status: "inbox", source: "import", created_at: "2026-12-09T00:00:00Z", updated_at: "2026-12-09T00:00:00Z", completed_at: null, decompose_failed: false,
        }]);
      }
      if (url.href.startsWith("https://example.test/rest/v1/fm_task_steps")) return Response.json([]);
      return undefined;
    });
    const input = { title: "統計の課題", status: "open", source: "import", goal: "第3章の演習", externalId: "notion:p-1" };
    expect((await post("/v1/tasks", input)).status).toBe(201);
    expect(calls[0]?.body).toMatchObject({ external_id: "notion:p-1", goal: "第3章の演習", source: "import", status: "inbox" });
    expect(calls).toHaveLength(1);
    expect((await post("/v1/tasks", input)).status).toBe(409);
  });
});
