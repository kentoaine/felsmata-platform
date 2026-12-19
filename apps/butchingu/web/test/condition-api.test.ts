import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { conditionRepository as repo, msUntilNextDay, todayLabel } from "../src/conditions";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
const at = "2026-12-10T09:05:00+09:00";

it("グループのコンディションの応答を画面の項目に変換し、名前はメンバーの一覧から付ける", async () => {
  const named = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
  request.mockResolvedValueOnce(Response.json({ members: [
    { user_id: id, state: "hidden" },
    { user_id: id, state: "waiting" },
    { user_id: id, state: "shared", level: "steady", axes: null, updated_at: at },
    { user_id: named, state: "shared", level: "good", axes: { sleep: "high", schedule: null }, updated_at: at },
  ] })).mockResolvedValueOnce(Response.json({ members: [
    { user_id: id, role: "member", status: "active", joined_at: "2026-12-02T00:00:00Z", display_name: null },
    { user_id: named, role: "owner", status: "active", joined_at: "2026-12-01T00:00:00Z", display_name: "さくら" },
  ] }));
  const name = "メンバー 2";
  expect(await repo.load("g/1")).toEqual([
    { id, name, state: "hidden" },
    { id, name, state: "waiting" },
    { id, name, state: "shared", level: "steady", axes: null, updatedAt: at },
    { id: named, name: "さくら", state: "shared", level: "good", axes: { sleep: "high", schedule: null }, updatedAt: at },
  ]);
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/groups/g%2F1/conditions", "/v1/groups/g%2F1/members"]);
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
    request.mockResolvedValueOnce(Response.json({ members: [row] })).mockResolvedValueOnce(Response.json({ members: [] }));
    await expect(repo.load("g")).rejects.toThrow();
  }
});

it("今日を東京の 4 時で区切る", () => {
  expect(todayLabel(new Date("2026-12-09T18:59:00Z"))).toBe("12月9日（水）");
  expect(todayLabel(new Date("2026-12-09T19:00:00Z"))).toBe("12月10日（木）");
});

it("次の東京 4 時までの時間を返す", () => {
  expect(msUntilNextDay(new Date("2026-12-09T18:59:00Z"))).toBe(60_000);
  expect(msUntilNextDay(new Date("2026-12-09T19:00:00Z"))).toBe(86_400_000);
  expect(msUntilNextDay(new Date("2026-12-09T18:59:59.250Z"))).toBe(750);
  expect(msUntilNextDay(new Date("2026-12-10T03:00:00Z"))).toBe(16 * 3_600_000);
});
