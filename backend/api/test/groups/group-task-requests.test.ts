import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import { background, env, fakeDb, request, userId } from "./group-request";

const group = crypto.randomUUID();
const task = crypto.randomUUID();
const recipient = crypto.randomUUID();
const id = crypto.randomUUID();
const path = `/v1/groups/${group}/tasks`;
const createPath = `${path}/${task}/requests`;
const replyPath = `${createPath}/${id}`;
const pending = { id, group_id: group, task_id: task, requested_by: userId, user_id: recipient, status: "pending" };
const row = {
  id: task, group_id: group, title: "準備", scope: "team", type_id: crypto.randomUUID(), status: "todo",
  start_at: null, due_at: null, created_by: userId, created_at: "2026-12-23T00:00:00Z", completed_at: null,
  assignments: [], links: [],
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("未割当のチームタスクに対応する返答待ちだけを担当とは別に返す", async () => {
  const db = fakeDb([pending, { ...pending, id: crypto.randomUUID(), task_id: crypto.randomUUID() }]);
  db.mockReturnValueOnce(Response.json([row]));
  const response = await request("GET", path);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ tasks: [{ id: task, assignments: [] }], requests: [pending] });
  const url = db.mock.calls[1]?.[0];
  expect(url?.pathname).toBe("/rest/v1/fm_group_task_requests");
  expect(url?.searchParams.get("group_id")).toBe(`eq.${group}`);
  expect(url?.searchParams.get("status")).toBe("eq.pending");
});

it.each([
  { label: "未配備", status: 404, data: { code: "missing" } },
  { label: "非公開の項目", status: 200, data: [{ ...pending, level: "low" }] },
  { label: "別チーム", status: 200, data: [{ ...pending, group_id: crypto.randomUUID() }] },
  { label: "回答済み", status: 200, data: [{ ...pending, status: "declined" }] },
])("依頼が読めないときもタスクを返し、返答待ち0件とは区別する $label", async ({ status, data }) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const db = fakeDb(data, status);
  db.mockReturnValueOnce(Response.json([row]));
  const response = await request("GET", path);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ tasks: [{ id: task, assignments: [] }], requests: null });
});

it("連携未設定でも同じ ID で依頼を再送できる。担当追加や通知は呼ばない", async () => {
  const db = fakeDb(id);
  const { ctx, waits } = background();
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await request("POST", createPath, { id, user_id: recipient }, { ctx });
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ id, status: "pending" });
  }
  expect(waits).toEqual([]);
  expect(db).toHaveBeenCalledTimes(2);
  for (const [url, init] of db.mock.calls) {
    expect(url.pathname).toBe("/rest/v1/rpc/fm_group_request_task");
    expect(init.body).toBe(JSON.stringify({ p_group_id: group, p_task_id: task, p_user_id: recipient, p_request_id: id }));
  }
});

it.each(["accepted", "declined", "withdrawn"])("返答・撤回は認証中の本人として対象の依頼だけに適用する %s", async status => {
  const db = fakeDb(status);
  const response = await request("PATCH", replyPath, { status });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ id, status });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.body])).toEqual([[
    "/rest/v1/rpc/fm_group_resolve_task_request",
    JSON.stringify({ p_group_id: group, p_task_id: task, p_request_id: id, p_status: status }),
  ]]);
});

it("不正な対象、代理返答、理由の送信、未認証を DB の手前で拒む", async () => {
  const db = fakeDb();
  expect((await app.request(createPath, { method: "POST" }, env)).status).toBe(401);
  for (const body of [{ id }, { user_id: recipient }, { id, user_id: recipient, requested_by: userId }]) {
    expect((await request("POST", createPath, body)).status).toBe(400);
  }
  for (const body of [{ status: "pending" }, { status: "declined", reason: "理由" }, { status: "accepted", user_id: recipient }]) {
    expect((await request("PATCH", replyPath, body)).status).toBe(400);
  }
  for (const target of [group, task, id]) {
    expect((await request("PATCH", replyPath.replace(target, "invalid"), { status: "accepted" })).status).toBe(400);
  }
  expect((await request("POST", createPath + "?requested_by=other", { id, user_id: recipient })).status).toBe(400);
  expect((await request("PATCH", replyPath + "?reason=other", { status: "declined" })).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it.each([403, 409, 404])("拒否・競合・未配備は成功にせず、通常の割り当ても使わない %i", async status => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const db = fakeDb({ code: "unavailable" }, status);
  const expected = status === 404 ? 502 : status;
  expect((await request("POST", createPath, { id, user_id: recipient })).status).toBe(expected);
  expect((await request("PATCH", replyPath, { status: "accepted" })).status).toBe(expected);
  expect(db).toHaveBeenCalledTimes(2);
});

it("異なる依頼 ID や回答が返っても成功にしない", async () => {
  fakeDb(crypto.randomUUID());
  expect((await request("POST", createPath, { id, user_id: recipient })).status).toBe(502);
  fakeDb("declined");
  expect((await request("PATCH", replyPath, { status: "accepted" })).status).toBe(502);
});
