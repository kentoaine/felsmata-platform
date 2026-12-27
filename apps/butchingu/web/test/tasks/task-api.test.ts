import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../../src/api";
import { taskRepository as repo } from "../../src/tasks/tasks";
import { listTeams } from "../../src/teams/teams";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

it.each([
  { linkedFmTaskId: null, linkDirection: null },
  { linkedFmTaskId: "shared", linkDirection: "to_group" },
  { linkedFmTaskId: "imported", linkDirection: "to_felsmata" },
])("グループの API 応答を画面の項目に変換し、承認待ちは担当の候補から除く (方向=$linkDirection)", async ({ linkedFmTaskId, linkDirection }) => {
  request.mockResolvedValueOnce(Response.json({ groups: [{ id: "g", name: "チームA", join_approval: "none", status: "active" }] }))
    .mockResolvedValueOnce(Response.json({ tasks: [{ id: "t", group_id: "g", scope: "team", title: "準備", type_id: "k",
      status: "doing", start_at: null, due_at: "2026-12-12", created_by: "m", assignments: [{ user_id: "m" }],
      linked_fm_task_id: linkedFmTaskId, linked_direction: linkDirection }] }))
    .mockResolvedValueOnce(Response.json({ types: [{ id: "k", name: "宿題", color_token: "blue" }] }))
    .mockResolvedValueOnce(Response.json({ members: [{ user_id: "m", role: "owner", status: "active" }, { user_id: "p", role: "member", status: "pending" }] }));
  expect(await listTeams()).toEqual([{ id: "g", name: "チームA", join_approval: "none", status: "active" }]);
  expect(await repo.load("g")).toEqual({
    tasks: [{ id: "t", groupId: "g", kind: "team", title: "準備", typeId: "k", status: "doing", startAt: null, dueAt: "2026-12-12", createdBy: "m", assigneeIds: ["m"], linkedFmTaskId, linkDirection }],
    taskLinks: linkDirection === "to_group" ? new Map([[linkedFmTaskId, "t"]]) : new Map(),
    types: [{ id: "k", name: "宿題", color: "blue" }], members: [{ id: "m", name: "メンバー m", role: "owner" }],
  });
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/groups", "/v1/groups/g/tasks", "/v1/groups/g/task-types", "/v1/groups/g/members"]);
  request.mockResolvedValueOnce(Response.json({ groups: null }));
  await expect(listTeams()).rejects.toThrow();
});

it("リンクの向きが省略された旧 API 応答はグループへの共有として扱う", async () => {
  request.mockResolvedValueOnce(Response.json({ tasks: [{ id: "t", group_id: "g", scope: "team", title: "準備", type_id: "k",
    status: "doing", start_at: null, due_at: null, created_by: "m", assignments: [], linked_fm_task_id: "shared" }] }))
    .mockResolvedValueOnce(Response.json({ types: [] })).mockResolvedValueOnce(Response.json({ members: [] }));
  const { tasks, taskLinks } = await repo.load("g");
  expect(tasks[0]).toMatchObject({ linkedFmTaskId: "shared", linkDirection: "to_group" });
  expect(taskLinks.get("shared")).toBe("t");
});

it("作成・期限の解除・担当の追加と解除を PR2 の個別の経路へ送る", async () => {
  const path = "/v1/groups/g/tasks";
  request.mockResolvedValueOnce(Response.json({ id: "t" })).mockResolvedValue(new Response(null, { status: 204 }));
  expect(await repo.create("g", { kind: "personal", title: "準備", typeId: "k" })).toBe("t");
  await repo.update("g", "t", { dueAt: null });
  await repo.assign("g", "t", "m", true);
  await repo.assign("g", "t", "m", false);
  expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
    [path, "POST", JSON.stringify({ scope: "personal", title: "準備", type_id: "k" })],
    [path + "/t", "PATCH", '{"due_at":null}'],
    [path + "/t/assignments", "POST", '{"user_id":"m"}'],
    [path + "/t/assignments/m", "DELETE", undefined],
  ]);
});

it("題名と種類の変更、削除は選んだグループのタスクに限る", async () => {
  request.mockResolvedValue(new Response(null, { status: 204 }));
  await repo.update("g/1", "t/1", { title: "資料を読む", typeId: "docs" });
  await repo.remove("g/1", "t/1");
  const path = "/v1/groups/g%2F1/tasks/t%2F1";
  expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
    [path, "PATCH", JSON.stringify({ title: "資料を読む", type_id: "docs" })],
    [path, "DELETE", undefined],
  ]);
});

it("選んだチームタスクを POST し、作成した本人のタスク ID を返す", async () => {
  request.mockResolvedValueOnce(Response.json({ fm_task_id: "inbox-task" }, { status: 201 }));
  expect(await repo.plan("g", "t")).toBe("inbox-task");
  expect(request.mock.calls).toEqual([["/v1/groups/g/tasks/t/plan", { method: "POST" }]]);
});

it("詳細を求めても従来の配分が返ったら、担当の候補と候補なしだけを読む", async () => {
  request.mockResolvedValueOnce(Response.json({ suggestions: [
    { task_id: "a", user_id: "m", reason: "fewest_tasks" },
    { task_id: "b", user_id: null, reason: "no_candidate" },
  ] }));
  expect(await repo.suggestDistribution("g/1")).toEqual({ suggestions: [{ taskId: "a", userId: "m" }, { taskId: "b", userId: null }] });
  expect(request.mock.calls).toEqual([["/v1/groups/g%2F1/tasks/distribution?details=1"]]);
});

it("知らない理由が混ざった候補だけ理由を外し、他の候補と今週の不足は残す", async () => {
  const reasons = ["light_week", "few_due_in_week", "fewest_tasks"];
  const shortfall = { count: 1, actions: ["reduce_scope", "discuss_deadline"] };
  request.mockResolvedValueOnce(Response.json({ suggestions: [
    { task_id: "a", user_id: "m", reason: "fewest_tasks", reasons: ["light_week", "unknown"] },
    { task_id: "b", user_id: "n", reason: "fewest_tasks", reasons },
    { task_id: "c", user_id: null, reason: "no_candidate" },
  ], shortfall }));
  expect(await repo.suggestDistribution("g")).toEqual({ suggestions: [
    { taskId: "a", userId: "m" }, { taskId: "b", userId: "n", reasons }, { taskId: "c", userId: null },
  ], shortfall });
});

it("経験のある人の一覧を候補なしの行でも読み、一覧が読めなければ候補と理由だけを残す", async () => {
  const row = { task_id: "a", user_id: "m", reason: "fewest_tasks", reasons: ["fewer_recent_requests", "done_same_type"] };
  request.mockResolvedValueOnce(Response.json({ suggestions: [
    { ...row, experienced_user_ids: ["m", "n"] }, { task_id: "b", user_id: null, reason: "no_candidate", experienced_user_ids: ["n"] },
    { ...row, task_id: "c", experienced_user_ids: [{ user_id: "n", count: 2 }] },
  ] }));
  expect(await repo.suggestDistribution("g")).toEqual({ suggestions: [
    { taskId: "a", userId: "m", reasons: row.reasons, experiencedUserIds: ["m", "n"] },
    { taskId: "b", userId: null, experiencedUserIds: ["n"] }, { taskId: "c", userId: "m", reasons: row.reasons },
  ] });
});

it("不足の件数や対策を読めないときも配分の候補は残す", async () => {
  for (const shortfall of [
    { count: 1, actions: ["reduce_scope", "unknown"] }, { count: 0, actions: ["discuss_deadline"] },
    { count: 2, actions: [] }, { count: 1.5, actions: ["reduce_scope"] }, null,
  ]) {
    request.mockResolvedValueOnce(Response.json({
      suggestions: [{ task_id: "a", user_id: "m", reason: "fewest_tasks", reasons: ["light_week"] }], shortfall,
    }));
    expect(await repo.suggestDistribution("g")).toEqual({ suggestions: [{ taskId: "a", userId: "m", reasons: ["light_week"] }] });
  }
});

it("従来の担当追加は担当なしの条件を引き続き指定できる", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await repo.assign("g", "t", "m", true, { ifUnassigned: true });
  expect(request.mock.calls).toEqual([["/v1/groups/g/tasks/t/assignments",
    expect.objectContaining({ method: "POST", body: '{"user_id":"m","if_unassigned":true}' })]]);
});

const pending = { id: "r", group_id: "g", task_id: "t", requested_by: "a", user_id: "b", status: "pending" };
const taskRequest = { id: "r", taskId: "t", requestedBy: "a", userId: "b" };
const unassigned = { id: "t", group_id: "g", scope: "team", title: "準備", type_id: "k", status: "todo",
  start_at: null, due_at: null, created_by: "a", assignments: [], linked_fm_task_id: null };

it("返答待ちを実際の担当に含めず、依頼の取得不可と0件を区別する", async () => {
  for (const requests of [[pending], [], undefined, null, [pending, pending],
    [{ ...pending, group_id: "other" }], [{ ...pending, status: "declined" }], [{ ...pending, level: "low" }]]) {
    request.mockResolvedValueOnce(Response.json({ tasks: [unassigned], requests }))
      .mockResolvedValueOnce(Response.json({ types: [] }))
      .mockResolvedValueOnce(Response.json({ members: [] }));
    const result = await repo.load("g");
    expect(result.tasks[0]?.assigneeIds).toEqual([]);
    if (requests?.length === 1 && requests[0] === pending) expect(result.requests?.get("t")).toEqual(taskRequest);
    else if (requests?.length === 0) expect(result.requests?.size).toBe(0);
    else expect(result.requests).toBeUndefined();
  }
});

it("依頼と返答を本人のセッションに限り、理由や依頼元 ID を本文に入れない", async () => {
  const target = { ...taskRequest, id: "r/1", taskId: "t/1" };
  const path = "/v1/groups/g%2F1/tasks/t%2F1/requests";
  request.mockResolvedValueOnce(Response.json({ id: target.id, status: "pending" }));
  await repo.requestTask("g/1", target);
  for (const status of ["accepted", "declined", "withdrawn"] as const) {
    request.mockResolvedValueOnce(Response.json({ id: target.id, status }));
    await repo.resolveRequest("g/1", target, status);
  }
  expect(request.mock.calls.map(([url, init, actor]) => [url, init?.method, init?.body, actor])).toEqual([
    [path, "POST", '{"id":"r/1","user_id":"b"}', "a"],
    [path + "/r%2F1", "PATCH", '{"status":"accepted"}', "b"],
    [path + "/r%2F1", "PATCH", '{"status":"declined"}', "b"],
    [path + "/r%2F1", "PATCH", '{"status":"withdrawn"}', "a"],
  ]);
});

it("異なる依頼の応答、空の成功応答、希望と異なる返答は保存成功にしない", async () => {
  request.mockResolvedValueOnce(Response.json({ id: "another", status: "pending" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ id: taskRequest.id, status: "declined" }));
  await expect(repo.requestTask("g", taskRequest)).rejects.toThrow();
  await expect(repo.requestTask("g", taskRequest)).rejects.toThrow();
  await expect(repo.resolveRequest("g", taskRequest, "accepted")).rejects.toThrow();
});

it("配分に想定外の理由や段階などが含まれる応答を拒む", async () => {
  const row = { task_id: "a", user_id: "m", reason: "fewest_tasks" };
  for (const response of [
    { suggestions: [row], level: "low" },
    ...[{ reason: "low" }, { level: "low" }, { score: 1 }, { axes: {} }, { user_id: null }]
      .map(extra => ({ suggestions: [{ ...row, ...extra }] })),
  ]) {
    request.mockResolvedValueOnce(Response.json(response));
    await expect(repo.suggestDistribution("g")).rejects.toThrow();
  }
});
