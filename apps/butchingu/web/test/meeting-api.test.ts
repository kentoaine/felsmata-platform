import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { meetingRepository as repo } from "../src/meetings";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

const base = "/v1/groups/g/meetings";
const draft = {
  title: "企画の確認", startAt: "2026-12-19T09:30:00+09:00", endAt: "2026-12-19T10:00:00+09:00",
  participantIds: ["member"], meetingUrl: "https://meet.example.invalid/room",
};
const fields = { title: draft.title, start_at: draft.startAt, end_at: draft.endAt, meeting_url: draft.meetingUrl };
const row = { ...fields, id: "m", group_id: "g", created_by: "member", participants: [{ user_id: "member" }] };

it("会議と在籍中のメンバーだけを読み、個別の経路でも同じ項目を返す", async () => {
  request.mockResolvedValueOnce(Response.json({ meetings: [row, { ...row, group_id: "other" }], has_more: true }))
    .mockResolvedValueOnce(Response.json({ members: [
      { user_id: "member", role: "member", status: "active" }, { user_id: "pending", role: "member", status: "pending" },
    ] })).mockResolvedValueOnce(Response.json(row));
  const meeting = { ...draft, id: "m", groupId: "g", createdBy: "member" };
  expect(await repo.load("g", 100)).toEqual({
    meetings: [meeting], hasMore: true, members: [{ id: "member", name: "メンバー member", role: "member" }],
  });
  expect(await repo.get("g", "m")).toEqual(meeting);
  expect(request.mock.calls.map(([path]) => path)).toEqual([base + "?offset=100", "/v1/groups/g/members", base + "/m"]);
});

it("会議ID・グループの不一致とHTTPS以外のリンクを拒む", async () => {
  for (const change of [{ id: "other" }, { group_id: "other" }, { meeting_url: "javascript:bad" }]) {
    request.mockResolvedValueOnce(Response.json({ ...row, ...change }));
    await expect(repo.get("g", "m")).rejects.toThrow();
  }
});

it("新規・変更・削除はグループ内の会議だけに送り、解除と省略を区別する", async () => {
  request.mockResolvedValue(Response.json({ id: "m" }));
  await repo.create("g", draft);
  await repo.update("g", "m", { title: "次の企画" });
  await repo.update("g", "m", { meetingUrl: null, participantIds: [] });
  await repo.remove("g", "m");
  expect(request.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    [base, "POST", JSON.stringify({ ...fields, participant_ids: ["member"] })],
    [base + "/m", "PATCH", JSON.stringify({ title: "次の企画" })],
    [base + "/m", "PATCH", JSON.stringify({ meeting_url: null, participant_ids: [] })],
    [base + "/m", "DELETE", undefined],
  ]);
});
