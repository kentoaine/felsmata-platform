import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { env, fakeDb, request, userId, web } from "./group-request";

const memberId = crypto.randomUUID();
const groupId = crypto.randomUUID();
const taskId = crypto.randomUUID();
const fmTaskId = crypto.randomUUID();
const base = `/v1/groups/${groupId}`;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  { action: "create", path: "/v1/groups", body: { id: groupId, name: "研究会" }, result: groupId, status: 201 },
  { action: "preview", path: "/v1/groups/invites/preview", body: { token: crypto.randomUUID() }, result: "研究会", status: 200 },
  { action: "accept", path: "/v1/groups/invites/accept", body: { token: crypto.randomUUID() }, result: "pending", status: 200 },
])("$action の回数を本人ごとに数え、上限で DB に送る前に 429 を返す", async ({ action, path, body, result, status }) => {
  const db = fakeDb(result);
  const limit = vi.spyOn(env.GROUP_LIMITER, "limit");
  expect((await request("POST", path, body)).status).toBe(status);
  limit.mockResolvedValueOnce({ success: false });
  const blocked = await request("POST", path, body);
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toEqual({ error: "rate_limited" });
  const counter = { key: `${action}:${userId}` };
  expect(limit.mock.calls).toEqual([[counter], [counter]]);
  expect(db).toHaveBeenCalledTimes(1);
});

it.each([
  { title: "" }, { title: "題".repeat(121) }, { start_at: "2026-12-11", due_at: "2026-12-10" },
  { status: "archived" },
])("タスクの不正な入力 %j は DB に届かない", async (change) => {
  const db = fakeDb();
  const res = await request("POST", `${base}/tasks`, { title: "準備", scope: "team", ...change });
  expect(res.status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("壊れた JSON を応答に含めずに拒否する", async () => {
  const db = fakeDb();
  const token = crypto.randomUUID();
  const res = await request("POST", "/v1/groups/invites/accept", `{"token":"${token}`);
  expect(res.status).toBe(400);
  expect(await res.text()).not.toContain(token);
  expect(db).not.toHaveBeenCalled();
});

it.each([
  [200, "", "pending"], [200, "", "active"], [403, "", "forbidden"], [403, "app required", "app_required"],
  [403, "invite expired", "invite_expired"], [403, "invite revoked", "invite_revoked"],
] as const)("招待トークンは RPC の本文にだけ渡す (%i %s %s)", async (status, reason, code) => {
  const token = crypto.randomUUID();
  const db = fakeDb(status === 200 ? code : { message: reason || token }, status);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", "/v1/groups/invites/accept", { token });
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(status === 200 ? { status: code } : { error: code });
  expect(db.mock.calls.map(([url, init]) => [url.pathname + url.search, init.method, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_accept_invite", "POST", JSON.stringify({ p_token: token })],
  ]);
  expect(log.mock.calls).toEqual(status === 200 ? [] : [["PostgREST", "fm_group_accept_invite", 403]]);
});

it.each([
  [200, "研究会", { name: "研究会" }], [403, "invite expired", { error: "invite_expired" }],
  [403, "invite revoked", { error: "invite_revoked" }], [403, "", { error: "forbidden" }],
] as const)("招待の確認は名前かエラーだけを返す (%i %s)", async (status, result, expected) => {
  const token = crypto.randomUUID();
  const db = fakeDb(status === 200 ? result : { message: result || token }, status);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", "/v1/groups/invites/preview", { token });
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(expected);
  expect(db.mock.calls.map(([url, init]) => [url.pathname + url.search, init.method, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_invite_preview", "POST", JSON.stringify({ p_token: token })],
  ]);
  expect(log.mock.calls).toEqual(status === 200 ? [] : [["PostgREST", "fm_group_invite_preview", 403]]);
});

it("有効な招待の一覧はグループ内の未取消・期限内の行から公開する列だけを選ぶ", async () => {
  const now = new Date().toISOString();
  vi.spyOn(Date.prototype, "toISOString").mockReturnValue(now);
  const link = { id: crypto.randomUUID(), created_at: now, expires_at: "2099-01-01T00:00:00Z" };
  const db = fakeDb([link]);
  const res = await request("GET", `${base}/invites`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ invites: [link] });
  expect(db.mock.calls.map(([url]) => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual([
    ["/rest/v1/fm_group_invites", { group_id: `eq.${groupId}`, select: "id,created_at,expires_at", revoked_at: "is.null", expires_at: `gt.${now}`, order: "created_at.desc,id" }],
  ]);
});

it.each(["active", "revoked", "missing"])("招待取消は有効・取消済みなら204、存在しなければ404を返す (%s)", async (state) => {
  const id = crypto.randomUUID();
  const db = fakeDb(state === "revoked" ? [{ id }] : [])
    .mockReturnValueOnce(Response.json(state === "active" ? [{ id }] : []));
  expect((await request("DELETE", `${base}/invites/${id}`)).status).toBe(state === "missing" ? 404 : 204);
  const target = { group_id: `eq.${groupId}`, id: `eq.${id}`, select: "id" };
  expect(db.mock.calls.map(([url, init]) => [init.method, Object.fromEntries(url.searchParams)])).toEqual([
    ["PATCH", { ...target, revoked_at: "is.null" }],
    ...(state === "active" ? [] : [["GET", { ...target, revoked_at: "not.is.null" }]]),
  ]);
});

it.each([
  ["POST", `${base}/members/${memberId}/approve`, "fm_group_approve_membership", { p_user_id: memberId }],
  ["DELETE", `${base}/members/${memberId}`, "fm_group_set_membership", { p_user_id: memberId, p_status: "removed" }],
  ["POST", `${base}/leave`, "fm_group_set_membership", { p_user_id: userId, p_status: "left" }],
] as const)("所属の変更 %s %s は対象と操作に必要な RPC 引数だけを送る", async (method, path, rpc, args) => {
  const db = fakeDb(null, 204);
  expect((await request(method, path)).status).toBe(204);
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.method, init.body])).toEqual([
    [`/rest/v1/rpc/${rpc}`, "POST", JSON.stringify({ p_group_id: groupId, ...args })],
  ]);
});

it.each(["POST", "PATCH"])("種類の %s は前後の空白を除いた名前を1〜40文字に制限する", async (method) => {
  const id = crypto.randomUUID();
  const path = method === "POST" ? `${base}/task-types` : `${base}/task-types/${id}`;
  const name = "種".repeat(40);
  const db = fakeDb([{ id, group_id: groupId, name, color_token: "blue", position: 0 }]);
  for (const invalid of [" ", name + "類"]) {
    expect((await request(method, path, { name: invalid })).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect((await request(method, path, { name: ` ${name} ` })).status).toBe(method === "POST" ? 201 : 200);
  const values = method === "POST" ? { name, group_id: groupId } : { name };
  expect(db.mock.calls.map(([, init]) => init.body)).toEqual([JSON.stringify(values)]);
});

it("開始日だけの変更が保存済みの期限を越えたときも入力エラーになる", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  fakeDb({ code: "23514" }, 400);
  const res = await request("PATCH", `${base}/tasks/${taskId}`, { start_at: "2026-12-15" });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid_input" });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_tasks", 400]]);
});

it("タスクの絞り込みをグループと担当を含めて DB に渡す", async () => {
  const db = fakeDb();
  const typeId = crypto.randomUUID();
  expect((await request("GET", `${base}/tasks?scope=team&type_id=${typeId}&status=todo&assignee=${userId}`)).status).toBe(200);
  expect(db.mock.calls.map(([url]) => Object.fromEntries(url.searchParams))).toMatchObject([{
    group_id: `eq.${groupId}`, scope: "eq.team", type_id: `eq.${typeId}`, status: "eq.todo", "matched.user_id": `eq.${userId}`,
  }]);
});

it("割り当てにグループと対象を明示し、DB の拒否を 403 で返す", async () => {
  const db = fakeDb({ message: taskId }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", `${base}/tasks/${taskId}/assignments`, { user_id: userId });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.body])).toEqual([[
    "/rest/v1/rpc/fm_group_assign_task", JSON.stringify({ p_group_id: groupId, p_task_id: taskId, p_user_id: userId }),
  ]]);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_assign_task", 403]]);
});

it("同じグループへの共有と再送は、どちらも同じ ID を 201 で返す", async () => {
  const db = fakeDb([{ id: taskId }]);
  for (let attempt = 0; attempt < 2; attempt++) {
    db.mockReturnValueOnce(Response.json(taskId));
    const res = await request("POST", `${base}/task-links`, { fm_task_id: fmTaskId });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ group_task_id: taskId });
  }
  const share = ["/rest/v1/rpc/fm_group_share_task", {}, "POST", JSON.stringify({ p_group_id: groupId, p_fm_task_id: fmTaskId })];
  const mirror = ["/rest/v1/fm_group_tasks", { group_id: `eq.${groupId}`, id: `eq.${taskId}`, select: "id" }, "GET", undefined];
  expect(db.mock.calls.map(([url, init]) => [url.pathname, Object.fromEntries(url.searchParams), init.method, init.body]))
    .toEqual([share, mirror, share, mirror]);
});

it("共有 RPC が別グループのタスク ID を返したら 409 を返す", async () => {
  const db = fakeDb([]);
  db.mockReturnValueOnce(Response.json(taskId));
  const res = await request("POST", `${base}/task-links`, { fm_task_id: fmTaskId });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "already_shared_to_another_group" });
});

it.each([
  ["42501", 403, "forbidden"], ["23505", 409, "conflict"],
] as const)("共有 RPC の拒否 %s を %i で返す", async (code, status, error) => {
  const db = fakeDb({ code }, status);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", `${base}/task-links`, { fm_task_id: fmTaskId });
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  expect(db).toHaveBeenCalledTimes(1);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_share_task", status]]);
});

it("グループタスクの ID で共有を外し、空の 204 を返す", async () => {
  const db = fakeDb(null, 204);
  const res = await request("DELETE", `${base}/task-links/${taskId}`);
  expect(res.status).toBe(204);
  expect(await res.text()).toBe("");
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.method, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_unshare_task", "POST", JSON.stringify({ p_group_task_id: taskId })],
  ]);
});

it.each([
  ["POST", `${base}/task-links`, { fm_task_id: "invalid" }],
  ["POST", `${base}/task-links`, { fm_task_id: fmTaskId, user_id: memberId }],
  ["DELETE", `${base}/task-links/invalid`, undefined],
] as const)("共有の不正な入力 %s %s %j は DB に届かない", async (method, path, body) => {
  const db = fakeDb();
  expect((await request(method, path, body)).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("同じグループのタスクと本人のリンクを一括で読み、共有・取り込みの向きか null を返す", async () => {
  const own = {
    id: taskId, group_id: groupId, title: "準備", scope: "personal", type_id: crypto.randomUUID(), status: "todo",
    start_at: null, due_at: null, created_by: userId, created_at: "2026-12-10T00:00:00Z", completed_at: null,
    assignments: [{ user_id: userId }],
  };
  const inbox = { ...own, id: crypto.randomUUID(), scope: "team", created_by: memberId };
  const inboxId = crypto.randomUUID();
  const peer = { ...own, id: crypto.randomUUID(), created_by: memberId, assignments: [{ user_id: memberId }] };
  const db = fakeDb([
    { ...own, links: [{ fm_task_id: fmTaskId, direction: "to_group" }] },
    { ...inbox, links: [{ fm_task_id: inboxId, direction: "to_felsmata" }] },
    { ...peer, links: [] },
  ]);
  const res = await request("GET", `${base}/tasks`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ tasks: [
    { ...own, linked_fm_task_id: fmTaskId, linked_direction: "to_group" },
    { ...inbox, linked_fm_task_id: inboxId, linked_direction: "to_felsmata" },
    { ...peer, linked_fm_task_id: null, linked_direction: null },
  ] });
  expect(db.mock.calls.map(([url]) => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual([
    ["/rest/v1/fm_group_tasks", {
      group_id: `eq.${groupId}`, "links.user_id": `eq.${userId}`, order: "created_at.asc,id.asc",
      select: "*,assignments:fm_group_task_assignments(user_id),links:fm_group_task_links(fm_task_id,direction)",
    }],
  ]);
});

const httpWeb = "http://web.example.invalid";

it.each<[string, string, string | null]>([
  ["/v1/groups", web, web], [base, web, web], [base, web + ".other", null],
  [base, httpWeb, null],
  ["/v1/tasks", web, null], ["/v1/groups-other", web, null],
])("CORS の適用範囲 %s と Origin %s", async (path, origin, expected) => {
  const res = await app.request(path, { method: "OPTIONS", headers: {
    Origin: origin, "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization,content-type",
  } }, { ...env, BUTCHINGU_WEB_ORIGINS: `${httpWeb}, ${web}` });
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(expected);
  if (expected) {
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("authorization");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("PATCH");
  }
});

it("未認証の応答もオリジンの設定に従う", async () => {
  for (const allowed of [undefined, web]) {
    const res = await app.request("/v1/groups", { headers: { Origin: web } }, { ...env, BUTCHINGU_WEB_ORIGINS: allowed });
    expect(res.status).toBe(401);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(allowed ?? null);
  }
});

it.each([web, web + ".other", httpWeb, undefined])("招待の発行は許可した Origin にだけリンクを返す (%s)", async origin => {
  const token = crypto.randomUUID();
  const id = crypto.randomUUID();
  const db = fakeDb([{ id, token }]);
  const res = await request("POST", `${base}/invites`, undefined, { origin, bindings: { BUTCHINGU_WEB_ORIGINS: `${httpWeb}, ${web}` } });
  expect(res.status).toBe(201);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ id, url: origin === web ? `${web}/join#${token}` : null, expires_in_days: 7 });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_issue_invite_link", JSON.stringify({ p_group_id: groupId })],
  ]);
});

it("参加の承認設定を検証して RPC に渡す", async () => {
  const db = fakeDb(null, 204);
  const path = `${base}/join-approval`;
  expect((await request("PATCH", path, { mode: "other" })).status).toBe(400);
  for (const mode of ["required", "none"]) expect((await request("PATCH", path, { mode })).status).toBe(204);
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.body])).toEqual(["required", "none"].map(mode => [
    "/rest/v1/rpc/fm_group_set_join_approval", JSON.stringify({ p_group_id: groupId, p_mode: mode }),
  ]));
});

it("所属チーム一覧に参加の承認設定を含める", async () => {
  const group = { id: groupId, name: "研究会", status: "active", created_by: userId, created_at: new Date().toISOString(), join_approval: "required" };
  fakeDb([group]);
  const res = await request("GET", "/v1/groups");
  expect(await res.json()).toEqual({ groups: [group] });
});

it("URL のグループに属するタスクを Inbox に入れ、本人のタスク ID を返す", async () => {
  const db = fakeDb(fmTaskId);
  db.mockReturnValueOnce(Response.json([{ id: taskId }]));
  const res = await request("POST", `${base}/tasks/${taskId}/plan`);
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ fm_task_id: fmTaskId });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, Object.fromEntries(url.searchParams), init.method, init.body])).toEqual([
    ["/rest/v1/fm_group_tasks", { group_id: `eq.${groupId}`, id: `eq.${taskId}`, select: "id" }, "GET", undefined],
    ["/rest/v1/rpc/fm_group_plan_task", {}, "POST", JSON.stringify({ p_group_task_id: taskId })],
  ]);
});

it("URL のグループにタスクがなければ取り込みを呼ばない", async () => {
  const db = fakeDb([]);
  expect((await request("POST", `${base}/tasks/${taskId}/plan`)).status).toBe(404);
  expect(db).toHaveBeenCalledTimes(1);
});

it.each([
  ["42501", 403, 403, "forbidden"], ["22023", 400, 400, "invalid_input"], ["54000", 413, 429, "rate_limited"],
] as const)("取り込みの拒否 %s を API のエラーに変換する", async (code, upstream, status, error) => {
  const db = fakeDb({ code }, upstream);
  db.mockReturnValueOnce(Response.json([{ id: taskId }]));
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", `${base}/tasks/${taskId}/plan`);
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_plan_task", upstream]]);
});

it("個人タスクの一覧は team を返し、作成時の source=team は拒否する", async () => {
  const db = fakeDb();
  expect((await request("POST", "/v1/tasks", { title: "準備", source: "team" })).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
  const row = {
    id: fmTaskId, title: "準備", status: "inbox", source: "team", category_id: null, goal: "", due_at: null,
    updated_at: "2026-12-10T00:00:00Z", fm_task_nodes: [],
    load: "normal", decompose_failed: false, created_at: "2026-12-10T00:00:00Z", completed_at: null, fm_task_phases: [], fm_task_steps: [],
  };
  db.mockImplementation(url => Response.json(url.searchParams.get("status") === "neq.done" ? [row] : []));
  const list = await request("GET", "/v1/tasks");
  expect(list.status).toBe(200);
  expect(await list.json()).toEqual({ categories: [], tasks: [row] });
});

it("メンバーの一覧は本人が付けた表示名を返し、付けていない人は null にする", async () => {
  const row = { group_id: groupId, user_id: memberId, role: "member", status: "active", joined_at: null };
  const db = fakeDb([{ ...row, display_name: "さくら" }, { ...row, user_id: userId, display_name: null }]);
  const res = await request("GET", `${base}/members`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ members: [{ ...row, display_name: "さくら" }, { ...row, user_id: userId, display_name: null }] });
  expect(db).toHaveBeenCalledOnce();
});

it("表示名は前後の空白を除いて20字までを本人の RPC に送り、空は名前を消す", async () => {
  const db = fakeDb(null, 204);
  const path = `${base}/display-name`;
  for (const [input, sent] of [[" さくら ", "さくら"], ["𠮷".repeat(20), "𠮷".repeat(20)], ["　", null], [null, null]] as const) {
    expect((await request("PUT", path, { display_name: input })).status).toBe(204);
    expect(db.mock.lastCall?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_name: sent }));
  }
  expect(db.mock.calls.every(([url]) => url.pathname === "/rest/v1/rpc/fm_group_set_display_name")).toBe(true);
  db.mockClear();
  for (const body of [{ display_name: "名".repeat(21) }, { display_name: "さく\nら" }, { display_name: 1 }, {},
    { display_name: "さくら", user_id: memberId }]) {
    expect((await request("PUT", path, body)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
});
