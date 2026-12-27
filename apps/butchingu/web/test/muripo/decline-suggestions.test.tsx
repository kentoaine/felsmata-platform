import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { ApiRequestError, apiRequest } from "../../src/api";
import { DeclineSuggestions } from "../../src/muripo/DeclineSuggestions";
import type { Meeting } from "../../src/meetings/meetings";
import { TeamShell } from "../../src/TeamShell";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const base = "/v1/groups/g";
const suggestion = {
  meetingId: "0f8fad5b-d9cb-469f-a165-70867728950e", title: "資料の確認",
  startsAt: "2026-12-26T01:00:00Z", endsAt: "2026-12-26T01:45:00Z",
  suggestion: "async", reason: "near_deadline",
};
const me = { userId: "me", share: "shared", level: "low", meetingMinutes: 350, dueTasks: 3, openTasks: 5, load: "heavy" };
const peer = { ...me, userId: "peer" };
const slack = { provider: "slack", connected: true, status: "active", channel_name: "連絡", workspace_name: "例", revision: 2 };
const connectors = { owner: false, message_limits: { slack: 2000, discord: 1900, line: 4900 },
  connectors: [slack, ...["line", "discord"].map(provider => ({ provider, connected: false, status: "disconnected" }))] };
const region = "あなただけの会議の提案";
const proposals = () => request.mock.calls.filter(([path]) => path.endsWith("/decline-suggestions"));
const posts = () => request.mock.calls.filter(([, init]) => init?.method === "POST");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T09:00:00+09:00"));
});
afterEach(() => { cleanup(); request.mockReset(); vi.useRealTimers(); });

function open(page: "condition" | "meetings", suggestions: unknown[] | number = [suggestion], members = [peer, me]) {
  let sent = false;
  const reply = (response: object) => Promise.resolve(Response.json(response));
  request.mockImplementation(path => {
    const meeting = {
      id: suggestion.meetingId, group_id: "g", title: suggestion.title, start_at: suggestion.startsAt, end_at: suggestion.endsAt,
      meeting_url: null, created_by: "peer",
      participants: [{ user_id: "me", attendance: sent ? "async" : "attending" }, { user_id: "peer", attendance: "attending" }],
    };
    switch (path) {
      case base + "/conditions": return reply({ members: [] });
      case base + "/load": return reply({ week: { start: "2026-12-21", end: "2026-12-27" }, members });
      case base + "/decline-suggestions":
        if (typeof suggestions === "number") return Promise.reject(new ApiRequestError("GET", suggestions));
        return reply(sent ? [] : suggestions);
      case base + "/meetings": return reply({ meetings: [meeting], has_more: false });
      case base + "/members": return reply({ members: ["me", "peer"].map(user_id => ({ user_id, role: "member", status: "active" })) });
      case base + "/meetings/" + meeting.id: return reply(meeting);
      case base + "/connectors?include=message_limits": return reply(connectors);
      case base + "/connectors/slack/messages":
        sent = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      default: return Promise.reject(new ApiRequestError("GET", 404));
    }
  });
  const view = (userId: string) => <MemoryRouter initialEntries={["/t/g/" + page]}>
    <TeamShell key={userId} userId={userId} onSignOut={() => Promise.resolve()}
      listTeams={() => Promise.resolve([{ id: "g", name: "チーム例", join_approval: "none" }])} />
  </MemoryRouter>;
  const { rerender } = render(view("me"));
  return (userId: string) => rerender(view(userId));
}

it.each(["meetings", "condition"] as const)("%s の提案から、本人が文面を確認して送ると一覧に新しい出欠が反映される", async page => {
  open(page);
  const panel = await screen.findByRole("region", { name: region });
  const link = within(panel).getByRole("link", { name: /文面での確認に切り替え/ });
  expect(link.textContent).toMatch(/資料の確認.*12月26日.*10:00〜10:45/);
  expect(link.textContent).toContain("期限の近いタスクが多い");
  expect(panel.textContent).toContain("出欠は自分で決められます");
  expect(proposals()[0]?.[2]).toBe("me");
  if (page === "condition") {
    const rows = within(screen.getByRole("region", { name: "今週の負荷" })).getAllByRole("listitem");
    expect(rows[0]?.textContent).not.toContain(suggestion.title);
    expect(rows[1]?.textContent).toContain(suggestion.title);
  }
  fireEvent.click(link);
  const send = await screen.findByRole("button", { name: "#連絡 に送る" });
  expect(screen.getByRole("heading", { name: suggestion.title })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "非同期での参加" }).checked).toBe(true);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "文面" });
  expect(field.value).toContain("メッセージで参加");
  expect(field.value).not.toContain("期限");
  expect(posts()).toHaveLength(0);
  fireEvent.click(send);
  await screen.findByText("現在の出欠は非同期です。");
  expect(posts()).toHaveLength(1);
  expect(posts()[0]?.[2]).toBe("me");
  const body = posts()[0]?.[1]?.body;
  assert(typeof body === "string");
  expect(JSON.parse(body)).toMatchObject({ meetingId: suggestion.meetingId, kind: "async", text: field.value, revision: 2 });
  expect(body).not.toMatch(/reason|near_deadline/);
  fireEvent.click(screen.getByRole("link", { name: "会議の一覧に戻る" }));
  expect((await screen.findByRole("article")).textContent).toContain("（あなた）・非同期");
  expect(screen.queryByRole("region", { name: region })).toBeNull();
});

it("同じ会議に参加する別の人がログインしても、前の人が選んだ提案を引き継がない", async () => {
  const signInAs = open("meetings");
  fireEvent.click(await screen.findByRole("link", { name: /文面での確認に切り替え/ }));
  const editor = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "文面" });
  expect((await editor()).value).toContain("メッセージで参加");
  signInAs("peer");
  expect((await editor()).value).toBe("");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "非同期での参加" }).checked).toBe(false);
  expect(posts()).toHaveLength(0);
});

it("不明な用件・理由・追加項目・不正な時刻の行を捨て、ほかの提案を残す", async () => {
  open("condition", [
    ...[{ suggestion: "other" }, { reason: "other" }, { userId: "peer" }, { score: 0 }, { startsAt: "today" },
      { endsAt: suggestion.startsAt }, { meetingId: "" }].map(extra => ({ ...suggestion, title: "表示しない", ...extra })),
    { ...suggestion, reason: "capacity_low", suggestion: "decline" },
    { ...suggestion, meetingId: crypto.randomUUID(), title: "相談会", reason: "week_heavy", suggestion: "reschedule" },
  ]);
  const panel = within(await screen.findByRole("region", { name: region }));
  expect(panel.getAllByRole("link")).toHaveLength(2);
  expect(panel.getByRole("link", { name: /辞退を相談/ }).textContent).toContain("余力が低めと共有している週");
  expect(panel.getByRole("link", { name: /日程の変更を相談/ }).textContent).toContain("今週は会議が多い");
  expect(document.body.textContent).not.toContain("表示しない");
});

it.each([{ result: [] }, { result: 404 }])("提案が空か 404 のときは会議のみ表示する $result", async ({ result }) => {
  open("meetings", result);
  await screen.findByRole("article");
  await waitFor(() => expect(proposals()).toHaveLength(1));
  expect(screen.queryByRole("region", { name: region })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ほかの人だけが詰まり気味のとき、その行から本人の提案を取得しない", async () => {
  open("condition", [suggestion], [peer, { ...me, load: "normal" }]);
  await screen.findByText("詰まり気味");
  expect(proposals()).toHaveLength(0);
  expect(screen.queryByText(suggestion.title)).toBeNull();
});

it("一覧に自分が出席する予定がなくても、続きにある会議だけは提案される", async () => {
  const meeting: Meeting = {
    id: suggestion.meetingId, groupId: "g", title: suggestion.title, startAt: suggestion.startsAt, endAt: suggestion.endsAt,
    meetingUrl: null, createdBy: "peer", participantIds: ["me"], attendance: new Map([["me", "declined"]]),
  };
  const panel = (hasMore: boolean) => <MemoryRouter>
    <DeclineSuggestions groupId="g" userId="me" data={{ meetings: [meeting], members: [], hasMore }} />
  </MemoryRouter>;
  const view = render(panel(false));
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json([suggestion, { ...suggestion, meetingId: crypto.randomUUID(), title: "次のページの会議" }]));
  view.rerender(panel(true));
  await screen.findByText("次のページの会議");
  expect(screen.queryByText(suggestion.title)).toBeNull();
  expect(proposals()).toHaveLength(1);
});

it("開いたまま会議が始まったら提案を消し、会議の一覧は保つ", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-26T09:59:59+09:00"));
  open("meetings");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByRole("region", { name: region })).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByRole("region", { name: region })).toBeNull();
  expect(screen.getByRole("article")).toBeTruthy();
});

it("提案だけの失敗を再試行でき、一覧にない会議は提案しない", async () => {
  open("meetings", 503);
  const alert = await screen.findByRole("alert");
  request.mockResolvedValueOnce(Response.json([{ ...suggestion, meetingId: crypto.randomUUID(), title: "別の会議" }, suggestion]));
  fireEvent.click(within(alert).getByRole("button", { name: "再試行" }));
  const panel = await screen.findByRole("region", { name: region });
  expect(panel.textContent).not.toContain("別の会議");
  expect(panel.textContent).toContain(suggestion.title);
});
