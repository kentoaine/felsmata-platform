import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { taskRepository as repo } from "../src/tasks";
import { listTeams } from "../src/teams";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

it("グループの API 応答を画面の項目に変換し、承認待ちは担当の候補から除く", async () => {
  request.mockResolvedValueOnce(Response.json({ groups: [{ id: "g", name: "チームA", status: "active" }] }))
    .mockResolvedValueOnce(Response.json({ tasks: [{ id: "t", group_id: "g", scope: "team", title: "準備", type_id: "k",
      status: "doing", start_at: null, due_at: "2026-12-12", created_by: "m", linked_fm_task_id: "fm-task", assignments: [{ user_id: "m" }] }] }))
    .mockResolvedValueOnce(Response.json({ types: [{ id: "k", name: "宿題", color_token: "blue" }] }))
    .mockResolvedValueOnce(Response.json({ members: [{ user_id: "m", role: "owner", status: "active" }, { user_id: "p", role: "member", status: "pending" }] }));
  expect(await listTeams()).toEqual([{ id: "g", name: "チームA", status: "active" }]);
  expect(await repo.load("g")).toEqual({
    tasks: [{ id: "t", groupId: "g", kind: "team", title: "準備", typeId: "k", status: "doing", startAt: null, dueAt: "2026-12-12", createdBy: "m", linkedFmTaskId: "fm-task", linkDirection: "to_group", assigneeIds: ["m"] }],
    types: [{ id: "k", name: "宿題", color: "blue" }], members: [{ id: "m", name: "メンバー m", role: "owner" }],
  });
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/groups", "/v1/groups/g/tasks", "/v1/groups/g/task-types", "/v1/groups/g/members"]);
  request.mockResolvedValueOnce(Response.json({ groups: null }));
  await expect(listTeams()).rejects.toThrow();
});

it.each([
  { linked_fm_task_id: "shared", linked_direction: "to_group" },
  { linked_fm_task_id: "imported", linked_direction: "to_felsmata" },
  { linked_fm_task_id: null, linked_direction: null },
])("タスクのリンクの向き $linked_direction を取得する", async link => {
  request.mockResolvedValueOnce(Response.json({ tasks: [{ id: "t", group_id: "g", scope: "team", title: "準備", type_id: "k",
    status: "doing", start_at: null, due_at: null, created_by: "m", assignments: [], ...link }] }))
    .mockResolvedValueOnce(Response.json({ types: [] })).mockResolvedValueOnce(Response.json({ members: [] }));
  expect((await repo.load("g")).tasks[0]).toMatchObject({ linkedFmTaskId: link.linked_fm_task_id, linkDirection: link.linked_direction });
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
