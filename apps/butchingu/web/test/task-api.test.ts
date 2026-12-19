import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { taskRepository as repo } from "../src/tasks";
import { listTeams } from "../src/teams";

vi.mock("../src/api", { spy: true });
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
    .mockResolvedValueOnce(Response.json({ members: [{ user_id: "m", role: "owner", status: "active", display_name: "さくら" }, { user_id: "p", role: "member", status: "pending" }] }));
  expect(await listTeams()).toEqual([{ id: "g", name: "チームA", join_approval: "none", status: "active" }]);
  expect(await repo.load("g")).toEqual({
    tasks: [{ id: "t", groupId: "g", kind: "team", title: "準備", typeId: "k", status: "doing", startAt: null, dueAt: "2026-12-12", createdBy: "m", assigneeIds: ["m"], linkedFmTaskId, linkDirection }],
    taskLinks: linkDirection === "to_group" ? new Map([[linkedFmTaskId, "t"]]) : new Map(),
    types: [{ id: "k", name: "宿題", color: "blue" }], members: [{ id: "m", name: "さくら", role: "owner" }],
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

it("選んだチームタスクを POST し、作成した本人のタスク ID を返す", async () => {
  request.mockResolvedValueOnce(Response.json({ fm_task_id: "inbox-task" }, { status: 201 }));
  expect(await repo.plan("g", "t")).toBe("inbox-task");
  expect(request.mock.calls).toEqual([["/v1/groups/g/tasks/t/plan", { method: "POST" }]]);
});

it("配分の読み取りは担当の候補と候補なしを区別する", async () => {
  request.mockResolvedValueOnce(Response.json({ suggestions: [
    { task_id: "a", user_id: "m", reason: "fewest_tasks" },
    { task_id: "b", user_id: null, reason: "no_candidate" },
  ] }));
  expect(await repo.suggestDistribution("g/1")).toEqual([{ taskId: "a", userId: "m" }, { taskId: "b", userId: null }]);
  expect(request.mock.calls).toEqual([["/v1/groups/g%2F1/tasks/distribution"]]);
});

it("配分の反映は既存の担当追加に担当なしの条件を付ける", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await repo.assign("g", "t", "m", true, { ifUnassigned: true });
  expect(request.mock.calls).toEqual([["/v1/groups/g/tasks/t/assignments",
    expect.objectContaining({ method: "POST", body: '{"user_id":"m","if_unassigned":true}' })]]);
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
