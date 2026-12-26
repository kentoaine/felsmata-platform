import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../../src/api";
import { conditionRepository as repo, weeklyLoadRepository } from "../../src/conditions/conditions";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
const at = "2026-12-10T09:05:00+09:00";
const week = { start: "2026-12-21", end: "2026-12-27" };
const counts = { userId: id, meetingMinutes: 100, dueTasks: 2, openTasks: 4, load: "heavy" };

it("今週は日付を省略し、日を指定したときはその日を含む月曜から日曜の負荷を受け取る", async () => {
  const data = { week, members: [
    { ...counts, share: "shared", level: "low" },
    { ...counts, userId: "b", share: "waiting", load: "normal" },
    { ...counts, userId: "c", share: "hidden", load: "light" },
  ] };
  request.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json(data));
  expect(await weeklyLoadRepository.load("g/1")).toEqual(data);
  expect(await weeklyLoadRepository.load("g/1", week.end)).toEqual(data);
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/groups/g%2F1/load", "/v1/groups/g%2F1/load?week=2026-12-27"]);
});

it("週の負荷は余分な値、非公開・更新待ちの段階、不正な件数を含む応答を拒む", async () => {
  const row = { ...counts, share: "hidden" };
  const data = { week, members: [row] };
  for (const response of [
    { ...data, score: 80 }, { ...data, week: { ...week, end: "2026-12-28" } }, { ...data, members: [row, row] },
    ...[{ level: "good" }, { share: "waiting", level: "low" }, { share: "shared", level: "fine" },
      { share: "shared", score: 80 }, { axes: {} }, { load: "high" }, { dueTasks: -1 }, { meetingMinutes: 0.5 },
      { openTasks: 1 }].map(extra => ({ week, members: [{ ...row, ...extra }] })),
  ]) {
    request.mockResolvedValueOnce(Response.json(response));
    await expect(weeklyLoadRepository.load("g")).rejects.toThrow();
  }
});

it("グループのコンディションの応答を画面の項目に変換する", async () => {
  request.mockResolvedValueOnce(Response.json({ members: [
    { user_id: id, state: "hidden" },
    { user_id: id, state: "waiting" },
    { user_id: id, state: "shared", level: "steady", axes: null, updated_at: at },
    { user_id: id, state: "shared", level: "good", axes: { sleep: "high", schedule: null }, updated_at: at },
  ] }));
  const name = "メンバー 0f8fad5b";
  expect(await repo.load("g/1")).toEqual([
    { id, name, state: "hidden" },
    { id, name, state: "waiting" },
    { id, name, state: "shared", level: "steady", axes: null, updatedAt: at },
    { id, name, state: "shared", level: "good", axes: { sleep: "high", schedule: null }, updatedAt: at },
  ]);
  expect(request).toHaveBeenCalledWith("/v1/groups/g%2F1/conditions");
});

it("点数・回復の軸・形の合わない行を含む応答を拒む", async () => {
  const shared = { user_id: id, state: "shared", level: "good", axes: { sleep: "high", schedule: "mid" }, updated_at: at };
  for (const row of [
    { ...shared, score: 80 },
    { ...shared, axes: { ...shared.axes, recovery: "high" } },
    { ...shared, axes: { ...shared.axes, sleep_score: 70 } },
    { user_id: id, state: "hidden", level: "good" },
    { user_id: id, state: "waiting", updated_at: at },
    { ...shared, level: "great" },
    { ...shared, updated_at: "yesterday" },
  ]) {
    request.mockResolvedValueOnce(Response.json({ members: [row] }));
    await expect(repo.load("g")).rejects.toThrow();
  }
});
