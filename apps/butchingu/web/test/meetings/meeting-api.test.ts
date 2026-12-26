import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../../src/api";
import { listCalendarMeetings, meetingRepository as repo } from "../../src/meetings/meetings";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

const base = "/v1/groups/g/meetings";
const draft = {
  title: "企画の確認", startAt: "2026-12-19T09:30:00+09:00", endAt: "2026-12-19T10:00:00+09:00",
  participantIds: ["member"], meetingUrl: "https://meet.example.invalid/room",
};
const fields = { title: draft.title, start_at: draft.startAt, end_at: draft.endAt, meeting_url: draft.meetingUrl };
const row = { ...fields, id: "m", group_id: "g", created_by: "member", participants: [{ user_id: "member" }] };

it("会議の参加候補は在籍順と権限を保ち、表示名には識別子の先頭8文字だけを使う", async () => {
  request.mockResolvedValueOnce(Response.json({ meetings: [], has_more: false }))
    .mockResolvedValueOnce(Response.json({ members: [
      { user_id: "member-123", role: "member", status: "active" },
      { user_id: "waiting", role: "member", status: "pending" },
      { user_id: "owner-456", role: "owner", status: "active" },
    ] }));
  expect((await repo.load("g/1")).members).toEqual([
    { id: "member-123", name: "メンバー member-1", role: "member" },
    { id: "owner-456", name: "メンバー owner-45", role: "owner" },
  ]);
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/groups/g%2F1/meetings", "/v1/groups/g%2F1/members"]);
});

it("カレンダーは月初から翌月初までの会議を全ページから集め、重複・他チーム・不要な情報を除く", async () => {
  const range = { from: "2026-12-01", to: "2027-01-01" };
  const signal = new AbortController().signal;
  request.mockResolvedValueOnce(Response.json({ meetings: [row, { ...row, group_id: "other" }], has_more: true }))
    .mockResolvedValueOnce(Response.json({ meetings: [row, { ...row, id: "next" }], has_more: false }));
  const expected = { id: "m", groupId: "g", title: draft.title, startAt: draft.startAt, endAt: draft.endAt };
  expect(await listCalendarMeetings("g", range, signal)).toEqual([expected, { ...expected, id: "next" }]);
  expect(request.mock.calls.map(([path, options]) => {
    const url = new URL(path, "https://example.invalid");
    return [url.pathname, Object.fromEntries(url.searchParams), options?.signal === signal];
  })).toEqual([
    [base, { from: "2026-12-01T00:00:00+09:00", to: "2027-01-01T00:00:00+09:00" }, true],
    [base, { from: "2026-12-01T00:00:00+09:00", to: "2027-01-01T00:00:00+09:00", offset: "2" }, true],
  ]);
});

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

it("会議の一覧と個別取得で未回答・欠席を読み分け、旧サーバーの参加者に未回答を補わない", async () => {
  const meeting = { ...row, participants: [{ user_id: "member", attendance: null }, { user_id: "peer", attendance: "declined" }] };
  request.mockResolvedValueOnce(Response.json({ meetings: [meeting], has_more: false }))
    .mockResolvedValueOnce(Response.json({ members: [] }))
    .mockResolvedValueOnce(Response.json(meeting))
    .mockResolvedValueOnce(Response.json(row));
  const answers = new Map([["member", null], ["peer", "declined"]]);
  expect((await repo.load("g")).meetings[0]?.attendance).toEqual(answers);
  expect((await repo.get("g", "m")).attendance).toEqual(answers);
  expect((await repo.get("g", "m")).attendance).toBeUndefined();
});

it.each(["attending", "declined", "async", null] as const)("出欠 %s だけをログイン中の本人として保存する", async attendance => {
  request.mockResolvedValueOnce(Response.json({ attendance }));
  await repo.setAttendance("g", "m", "member", attendance);
  expect(request.mock.calls).toEqual([[base + "/m/attendance", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ attendance }),
  }, "member"]]);
});

it("保存した回答を確認できなければ成功にしない", async () => {
  for (const response of [{}, { attendance: "wrong" }, { attendance: "attending" }]) {
    request.mockResolvedValueOnce(Response.json(response));
    await expect(repo.setAttendance("g", "m", "member", "declined")).rejects.toThrow();
  }
});

it("未回答からの変更も直前の回答を送って古い保存の上書きを防ぐ", async () => {
  request.mockResolvedValueOnce(Response.json({ attendance: "async" }));
  await repo.setAttendance("g", "m", "member", "async", null);
  expect(request.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ attendance: "async", previous: null }));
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
