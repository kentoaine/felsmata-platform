import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import * as distribution from "../src/task-distribution";
import { env, fakeDb, request, userId } from "./group-request";

const groupId = crypto.randomUUID();
const path = `/v1/groups/${groupId}/tasks/distribution`;
const first = "10000000-0000-4000-8000-000000000001";
const second = "20000000-0000-4000-8000-000000000002";
const empty = { level: null, sleep_band: null, schedule_band: null, updated_at: null };
const hidden = { user_id: first, state: "hidden", ...empty };
const shared = { user_id: userId, state: "shared", level: "low", sleep_band: "high", schedule_band: "mid",
  updated_at: "2026-12-19T03:00:00Z" };
const task = { id: crypto.randomUUID(), due_at: null, assignments: [] };
const due = { ...task, id: crypto.randomUUID(), due_at: "2026-12-21" };
const meeting = {
  start_at: "2026-12-21T00:00:00+09:00", end_at: "2026-12-21T10:00:00+09:00",
  participants: [{ user_id: first, attendance: "attending" }],
};

beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-21T00:30:00+09:00")); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function prepare(members: unknown[], tasks: unknown[] = [task], meetings: unknown[] = []) {
  return fakeDb(new Map<string, unknown>([
    ["rpc/fm_group_condition_shares", members], ["fm_group_meetings", meetings],
    ["fm_group_tasks", tasks], ["fm_group_task_requests", []],
    ["rpc/fm_group_request_options", []],
  ]));
}

it("同じグループの週負荷と配分に同じタスク一覧を使い、従来の応答には候補と理由だけを返す", async () => {
  const db = prepare([shared, hidden, { ...hidden, user_id: second, state: "waiting" }],
    [task, { ...task, id: crypto.randomUUID(), assignments: [{ user_id: first }] }, due]);
  const res = await request("GET", path);
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ suggestions: [
    { task_id: due.id, user_id: second, reason: "fewest_tasks" },
    { task_id: task.id, user_id: first, reason: "fewest_tasks" },
  ] });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, Object.fromEntries(url.searchParams), init.method, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_condition_shares", {}, "POST", JSON.stringify({ p_group_id: groupId })],
    ["/rest/v1/fm_group_meetings", {
      select: "start_at,end_at,participants:fm_group_meeting_participants(user_id,attendance)", group_id: `eq.${groupId}`,
      end_at: "gt.2026-12-20T15:00:00.000Z", start_at: "lt.2026-12-27T15:00:00.000Z",
      order: "start_at.asc,id.asc", limit: "500", offset: "0",
    }, "GET", undefined],
    ["/rest/v1/fm_group_tasks", {
      select: "id,due_at,assignments:fm_group_task_assignments(user_id)", group_id: `eq.${groupId}`,
      scope: "eq.team", status: "in.(todo,doing)", order: "id.asc", limit: "500", offset: "0",
    }, "GET", undefined],
    ["/rest/v1/fm_group_task_requests", {
      select: "id,group_id,task_id,requested_by,user_id,status", group_id: `eq.${groupId}`,
      status: "eq.pending", order: "task_id.asc", limit: "500", offset: "0",
    }, "GET", undefined],
    ["/rest/v1/rpc/fm_group_request_options", {}, "POST", JSON.stringify({ p_group_id: groupId })],
  ]);
});

it("会議が多い人と低めを共有した人を外し、唯一余裕がある人には担当中の仕事があっても提案する", async () => {
  const assigned = { ...task, id: crypto.randomUUID(), assignments: [{ user_id: second }] };
  prepare([hidden, shared, { ...hidden, user_id: second, state: "waiting" }], [assigned, due], [meeting]);
  expect(await (await request("GET", path)).json()).toEqual({
    suggestions: [{ task_id: due.id, user_id: second, reason: "fewest_tasks" }],
  });
});

it("今週の会議が少ない人を、未完了の件数が少ないふつうの人より先に提案する", async () => {
  const assigned = { ...task, id: crypto.randomUUID(), assignments: [{ user_id: second }] };
  prepare([hidden, { ...shared, user_id: second, level: "steady" }], [assigned, task],
    [{ ...meeting, end_at: "2026-12-21T03:00:00+09:00" }]);
  expect(await (await request("GET", path)).json()).toEqual({
    suggestions: [{ task_id: task.id, user_id: second, reason: "fewest_tasks" }],
  });
});

it("読めない更新時刻は既存の共有画面と同様に記録待ちとして扱う", async () => {
  prepare([{ ...shared, user_id: first, updated_at: "infinity" }, { ...hidden, user_id: second }]);
  expect(await (await request("GET", path)).json()).toEqual({
    suggestions: [{ task_id: task.id, user_id: first, reason: "fewest_tasks" }],
  });
});

it("停止・非所属で共有関数が拒否したら、タスクを読まず 403 にする", async () => {
  const db = fakeDb({ message: groupId }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("GET", path);
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
  expect(db).toHaveBeenCalledTimes(1);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_condition_shares", 403]]);
});

it("未認証・不正なグループ ID は DB に届かない", async () => {
  const db = fakeDb();
  expect((await app.request(path, {}, env)).status).toBe(401);
  expect((await request("GET", "/v1/groups/invalid/tasks/distribution")).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("共有行に想定外の列や非公開の段階が来たら提案しない", async () => {
  for (const row of [{ ...shared, score: 1 }, { ...hidden, level: "low" }]) {
    const db = prepare([row]);
    const res = await request("GET", path);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "unexpected_data" });
    expect(db).toHaveBeenCalledTimes(1);
  }
});

it.each([{ level: "low" }, { axes: {} }, { score: 1 }])("提案への余分な項目の混入は 502 にする %j", async extra => {
  prepare([hidden]);
  const unsafe = { task_id: task.id, user_id: first, reason: "fewest_tasks" as const, ...extra };
  vi.spyOn(distribution, "suggestDistribution").mockReturnValue([unsafe]);
  const res = await request("GET", path);
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: "unexpected_data" });
});

it("上限に達した不完全なメンバー一覧では配分しない", async () => {
  const db = prepare(Array.from({ length: 1000 }, () => ({ ...hidden, user_id: crypto.randomUUID() })));
  expect((await request("GET", path)).status).toBe(502);
  expect(db).toHaveBeenCalledTimes(1);
});

it("次のページにある担当中のタスクも数えてから候補を決める", async () => {
  const db = fakeDb([]);
  const page = Array.from({ length: 499 }, () => ({
    id: crypto.randomUUID(), due_at: null, assignments: [{ user_id: first }, { user_id: second }],
  }));
  db.mockReturnValueOnce(Response.json([hidden, { ...hidden, user_id: second }]))
    .mockReturnValueOnce(Response.json([]))
    .mockReturnValueOnce(Response.json([task, ...page]))
    .mockReturnValueOnce(Response.json([{ ...task, id: crypto.randomUUID(), assignments: [{ user_id: first }] }]));
  const res = await request("GET", path);
  expect(await res.json()).toEqual({ suggestions: [{ task_id: task.id, user_id: second, reason: "fewest_tasks" }] });
  expect(db.mock.calls.filter(([url]) => url.pathname.endsWith("/fm_group_tasks"))
    .map(([url]) => url.searchParams.get("offset"))).toEqual(["0", "500"]);
});

it("返答待ちのタスクには重ねて提案せず、依頼が集中しないよう候補を選ぶ", async () => {
  fakeDb(new Map<string, unknown>([
    ["rpc/fm_group_condition_shares", [hidden, { ...hidden, user_id: second }]],
    ["fm_group_meetings", []],
    ["fm_group_tasks", [task, due]],
    ["rpc/fm_group_request_options", []],
    ["fm_group_task_requests", [{ id: crypto.randomUUID(), group_id: groupId, task_id: task.id,
      user_id: first, requested_by: second, status: "pending" }]],
  ]));
  expect(await (await request("GET", path)).json()).toEqual({
    suggestions: [{ task_id: due.id, user_id: second, reason: "fewest_tasks" }],
  });
});

it("見送った人を同じ仕事にもう一度提案せず、履歴も候補者一覧も返さない", async () => {
  fakeDb(new Map<string, unknown>([
    ["rpc/fm_group_condition_shares", [hidden, { ...hidden, user_id: second }, shared]],
    ["fm_group_meetings", []],
    ["fm_group_tasks", [task, due]], ["fm_group_task_requests", []],
    ["rpc/fm_group_request_options", [{ task_id: due.id, user_ids: [second] }, { task_id: task.id, user_ids: [userId] }]],
  ]));
  expect(await (await request("GET", path)).json()).toEqual({ suggestions: [
    { task_id: due.id, user_id: second, reason: "fewest_tasks" },
    { task_id: task.id, user_id: null, reason: "no_candidate" },
  ] });
});

it("配分の確定は既存の担当追加に条件を渡し、先に担当が付いたら 409 を返す", async () => {
  const db = fakeDb({ code: "PT409" }, 409);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const url = `/v1/groups/${groupId}/tasks/${task.id}/assignments`;
  expect((await request("POST", url, { user_id: first, if_unassigned: "true" })).status).toBe(400);
  const res = await request("POST", url, { user_id: first, if_unassigned: true });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "conflict" });
  expect(db.mock.calls.map(([endpoint, init]) => [endpoint.pathname, init.body])).toEqual([[
    "/rest/v1/rpc/fm_group_assign_task",
    JSON.stringify({ p_group_id: groupId, p_task_id: task.id, p_user_id: first, p_if_unassigned: true }),
  ]]);
});
