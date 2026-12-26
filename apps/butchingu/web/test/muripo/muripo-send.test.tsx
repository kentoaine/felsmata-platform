import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, assert, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as z from "zod/mini";
import { ApiError, apiRequest } from "../../src/api";
import { providers, type Provider } from "../../src/connectors/connectors";
import { meetingRepository, type Meeting } from "../../src/meetings/meetings";
import { muripoApi } from "../../src/muripo/muripo";
import { MuripoDestination } from "../../src/muripo/MuripoDestination";
import { MuripoPage } from "../../src/muripo/MuripoPage";
import { TeamShell } from "../../src/TeamShell";
import { installTestDialog } from "../dialog";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const base = "/v1/groups/g/connectors";
const meeting: Meeting = {
  groupId: "g", id: "one", title: "サンプル会議", createdBy: "peer", participantIds: ["me", "peer"],
  meetingUrl: null, startAt: "2026-12-19T10:00:00+09:00", endAt: "2026-12-19T10:45:00+09:00",
};
const limits = { slack: 2000, discord: 1976, line: 4976 };
const connected = (provider: Provider, channel_name: string | null) => ({
  provider, connected: true, status: "active", workspace_name: "サンプル", channel_name, revision: 7,
});
const slack = connected("slack", "連絡");
const discord = connected("discord", "相談");
const line = connected("line", "談話室");
const text = " 今日は欠席します。\n資料は後で確認します。";
const sent = () => new Response(null, { status: 204 });
const error = (status: number, error: string, extra = {}) => new ApiError(Response.json({ error, ...extra }, { status }), "POST");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const type = (value: string) => fireEvent.change(screen.getByRole("textbox", { name: "文面" }), { target: { value } });
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });
const posts = () => request.mock.calls.filter(([path]) => path.endsWith("/messages"));
const primary = () => Array.from(document.querySelectorAll("button.primary"), node => node.textContent);
const writeText = vi.fn<(text: string) => Promise<void>>();
function message(index: number) {
  const body = posts()[index]?.[1]?.body;
  assert(typeof body === "string");
  return z.strictObject({
    sendId: z.uuid(), revision: z.int(), text: z.string(), meetingId: z.literal("one"), kind: z.enum(["decline", "async", "reschedule"]),
  }).parse(JSON.parse(body));
}

function list(rows: Partial<Record<Provider, object>>) {
  request.mockResolvedValueOnce(Response.json({ owner: false, message_limits: limits,
    connectors: providers.map(provider => rows[provider] ?? { provider, connected: false, status: "disconnected" }) }));
}
const page = (readOnly = false) => <MemoryRouter>
  <MuripoPage groupId="g" meetingId="one" userId="me" Destination={MuripoDestination} readOnly={readOnly} />
</MemoryRouter>;
async function open(rows: Partial<Record<Provider, object>> = { slack }) {
  list(rows);
  const view = render(page());
  await screen.findByRole("group", { name: "送り先" });
  type(text);
  return view;
}

beforeAll(installTestDialog);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T09:00:00+09:00"));
  vi.spyOn(meetingRepository, "get").mockResolvedValue(meeting);
  vi.spyOn(meetingRepository, "load").mockResolvedValue({
    meetings: [{ ...meeting, attendance: new Map([["me", "declined"]]) }],
    members: [{ id: "me", role: "member", name: "メンバーA" }], hasMore: false,
  });
  vi.stubGlobal("navigator", { clipboard: { writeText } });
});
afterEach(() => {
  cleanup(); request.mockReset(); writeText.mockReset(); vi.restoreAllMocks(); vi.useRealTimers();
});

it("手入力の連絡で会議と用件を送り、出欠を読み直してから同じチームの分担を確認できる", async () => {
  list({ slack });
  render(<MemoryRouter initialEntries={["/t/g/meetings/one/muripo"]}>
    <TeamShell userId="me" listTeams={() => Promise.resolve([{ id: "g", name: "例", join_approval: "none" }])}
      onSignOut={() => Promise.resolve()} />
  </MemoryRouter>);
  await screen.findByRole("button", { name: "#連絡 に送る" });
  click("例文を使う");
  type(text);
  click("コピー");
  await screen.findByText(/コピーだけでは送信されません/);
  expect(screen.queryByText("連絡済み")).toBeNull();
  expect(request).toHaveBeenCalledExactlyOnceWith(base + "?include=message_limits");
  request.mockResolvedValueOnce(sent());
  click("#連絡 に送る");
  await screen.findByText("連絡済み");
  expect(message(0)).toMatchObject({ text, meetingId: "one", kind: "decline" });
  expect(posts()[0]?.[2]).toBe("me");
  await screen.findByText("現在の出欠は欠席です。");
  expect(screen.getByText(/日程やタスクの担当は変わりません/)).toBeTruthy();
  const link = screen.getByRole("link", { name: "チームの分担を確認" });
  expect(link.getAttribute("href")).toBe("/t/g/tasks");
  request.mockResolvedValueOnce(Response.json({ tasks: [{
    id: "t", group_id: "g", scope: "team", type_id: "k", title: "議題を整理する", status: "todo", start_at: null,
    due_at: null, created_by: "me", assignments: [], linked_fm_task_id: null,
  }] })).mockResolvedValueOnce(Response.json({ types: [] }))
    .mockResolvedValueOnce(Response.json({ members: [{ user_id: "me", status: "active", role: "member" }] }))
    .mockResolvedValueOnce(Response.json({ suggestions: [{ task_id: "t", user_id: null, reason: "no_candidate" }] }));
  fireEvent.click(link);
  fireEvent.click(await screen.findByRole("button", { name: "配分を提案" }));
  await screen.findByRole("combobox", { name: "「議題を整理する」の担当" });
  expect(request.mock.calls.map(([path, init]) => [path, init?.method ?? "GET"])).toEqual([
    [base + "?include=message_limits", "GET"], [base + "/slack/messages", "POST"],
    ["/v1/groups/g/tasks", "GET"], ["/v1/groups/g/task-types", "GET"], ["/v1/groups/g/members", "GET"],
    ["/v1/groups/g/tasks/distribution?details=1", "GET"],
  ]);
  expect(document.body.textContent).not.toMatch(/サンプル会議|欠席|連絡済み/);
});

it("会議の参加者から外れたときは文面を残し、送り先と送信操作を隠す", async () => {
  await open();
  vi.spyOn(meetingRepository, "get").mockResolvedValue({ ...meeting, participantIds: ["peer"] });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await screen.findByText(/参加者だけが送信できます/);
  expect(screen.queryByRole("group", { name: "送り先" })).toBeNull();
  expect(screen.queryByRole("button", { name: /に送る/ })).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "文面" }).value).toBe(text);
  expect(posts()).toHaveLength(0);
});

it("参加者以外の直接リンクでは送り先を取得しない", async () => {
  vi.spyOn(meetingRepository, "get").mockResolvedValue({ ...meeting, participantIds: [] });
  render(page());
  await screen.findByText(/参加者だけが送信できます/);
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /に送る/ })).toBeNull();
});

it("同じ本文でも用件を変えたら別の ID で送り、送信中に変わった実際の出欠を表示する", async () => {
  const load = vi.spyOn(meetingRepository, "load");
  await open();
  request.mockRejectedValueOnce(new TypeError());
  click("#連絡 に送る");
  await screen.findByText(/送信結果が不明/);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(radio(/日程の変更/));
  expect(screen.getByText(/元の時間は「欠席」/)).toBeTruthy();
  load.mockResolvedValueOnce({
    meetings: [{ ...meeting, attendance: new Map([["me", "attending"]]) }],
    members: [{ id: "me", role: "member", name: "メンバーA" }], hasMore: false,
  });
  request.mockResolvedValueOnce(sent());
  click("#連絡 に送る");
  await screen.findByText("現在の出欠は出席です。");
  expect(message(1)).toMatchObject({ text, meetingId: "one", kind: "reschedule" });
  expect(message(1).sendId).not.toBe(message(0).sendId);
  expect(request.mock.calls.some(([path]) => path.endsWith("/attendance"))).toBe(false);
});

it("送信後の出欠の読み直しに失敗しても連絡済みと文面を保ち、再試行で再送しない", async () => {
  await open();
  vi.spyOn(meetingRepository, "load").mockRejectedValueOnce(new Error());
  request.mockResolvedValueOnce(sent());
  click("#連絡 に送る");
  await screen.findByText("会議を更新できませんでした。");
  expect(screen.getByText("連絡済み")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /に送る/ })).toBeNull();
  vi.spyOn(meetingRepository, "get").mockResolvedValue({ ...meeting, attendance: new Map([["me", "declined"]]) });
  click("再試行");
  await screen.findByText("現在の出欠は欠席です。");
  expect(button("#連絡 に送る").disabled).toBe(true);
  expect(posts()).toHaveLength(1);
});

it("会議から開き、生成や送り先の選択だけでは送らず、本人が直した文面を1か所にだけ送る", async () => {
  list({ slack, discord, line });
  vi.spyOn(muripoApi, "draft").mockResolvedValue({ decision: "allowed", source: "template", reason: "requested", draft: "下書き" });
  render(<MemoryRouter initialEntries={["/t/g/meetings/one/muripo"]}>
    <TeamShell userId="me" listTeams={() => Promise.resolve([{ id: "g", name: "例", join_approval: "none" }])}
      onSignOut={() => Promise.resolve()} />
  </MemoryRouter>);
  await screen.findByRole("group", { name: "送り先" });
  expect(primary()).toEqual(["コピー"]);
  expect(screen.queryByRole("button", { name: /送る/ })).toBeNull();
  fireEvent.click(screen.getByText("AI で下書き（任意）"));
  click("文面を作る");
  await screen.findByDisplayValue("下書き");
  type(text);
  fireEvent.click(radio(/Discord #相談/));
  expect(primary()).toEqual(["#相談 に送る"]);
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  expect(request).toHaveBeenCalledExactlyOnceWith(base + "?include=message_limits");
  request.mockResolvedValueOnce(sent());
  click("#相談 に送る");
  await screen.findByText("Discord の #相談 に送りました。");
  expect(request).toHaveBeenCalledTimes(2);
  expect(posts()[0]?.[0]).toBe(base + "/discord/messages");
  expect(posts()[0]?.[1]?.method).toBe("POST");
  expect(message(0)).toMatchObject({ revision: 7, text });
  expect(button("#相談 に送る").disabled).toBe(true);
  fireEvent.click(radio(/LINE 談話室/));
  fireEvent.click(radio(/Discord/));
  fireEvent.click(screen.getByRole("checkbox", { name: /もう一度送る/ }));
  expect(posts()).toHaveLength(1);
  request.mockResolvedValueOnce(sent());
  click("#相談 に送る");
  await screen.findByText("Discord の #相談 に送りました。");
  expect(message(1).sendId).not.toBe(message(0).sendId);
  expect(button("#相談 に送る").disabled).toBe(true);
});

it("一つだけ送れる場合は選択済み。二度押しを防ぎ、通信中に編集しても送った文と取り違えない", async () => {
  await open({ slack, discord: connected("discord", null), line: { ...line, status: "reconnect_required" } });
  expect(radio(/Slack #連絡/).checked).toBe(true);
  let finish: (() => void) | undefined;
  request.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(sent()); }));
  const send = button("#連絡 に送る");
  act(() => { send.click(); send.click(); });
  expect(send.disabled).toBe(true);
  expect(screen.getByText(/送信中/)).toBeTruthy();
  type("新しい文面");
  expect(posts()).toHaveLength(1);
  expect(message(0).text).toBe(text);
  assert(finish);
  finish();
  await screen.findByText(/前の文面を Slack の #連絡 に送りました/);
  expect(screen.queryByText("連絡済み")).toBeNull();
  expect(send.disabled).toBe(false);
  type(text);
  expect(send.disabled).toBe(true);
});

it("変更後の名前と版を表示し、押し直したときだけ新しい ID で送る", async () => {
  await open();
  request.mockRejectedValueOnce(error(409, "slack_destination_changed", { destination: { channel_name: "次", revision: 8 } }));
  click("#連絡 に送る");
  await screen.findByText(/送り先が変わりました。Slack の #次/);
  expect(screen.queryByText(/#連絡/)).toBeNull();
  expect(posts()).toHaveLength(1);
  request.mockResolvedValueOnce(sent());
  click("#次 に送る");
  await screen.findByText("Slack の #次 に送りました。");
  expect(message(1)).toMatchObject({ text, revision: 8 });
  expect(message(1).sendId).not.toBe(message(0).sendId);
});

it.each([
  new TypeError(), error(409, "line_send_in_progress"), error(500, "internal_error"),
])("通信切断や処理中は確認を促し、権限のエラーを挟んでも手動の再試行は同じ ID を使う", async failure => {
  await open({ line });
  request.mockRejectedValueOnce(failure);
  click("談話室 に送る");
  await screen.findByText(/送信結果が不明.*LINE の投稿先を確認/);
  fireEvent.click(radio(/Slack/));
  fireEvent.click(radio(/LINE/));
  type("編集");
  type(text);
  expect(posts()).toHaveLength(1);
  request.mockRejectedValueOnce(error(401, "unauthorized"));
  click("談話室 に送る");
  await screen.findByText("ログインし直してください。");
  expect(message(1)).toEqual(message(0));
  request.mockResolvedValueOnce(sent());
  click("談話室 に送る");
  await screen.findByText("LINE の 談話室 に送りました。");
  expect(message(2)).toEqual(message(0));
});

it("通信が切れた後に書き直した文面には新しい ID を使い、本文をブラウザに保存しない", async () => {
  const save = vi.spyOn(Storage.prototype, "setItem");
  await open();
  request.mockRejectedValueOnce(new TypeError());
  click("#連絡 に送る");
  await screen.findByText(/送信結果が不明/);
  type("書き直した文面");
  request.mockResolvedValueOnce(sent());
  click("#連絡 に送る");
  await screen.findByText("Slack の #連絡 に送りました。");
  expect(message(1).text).toBe("書き直した文面");
  expect(message(1).sendId).not.toBe(message(0).sendId);
  expect(save).not.toHaveBeenCalled();
});

it("配信結果が不明と記録されたら、同じ文面の送信を止め、投稿先の確認とコピーを案内する", async () => {
  await open({ line });
  request.mockRejectedValueOnce(error(502, "line_delivery_unknown"));
  click("談話室 に送る");
  await screen.findByText(/送信結果が不明.*LINE の投稿先を確認.*コピー/);
  expect(button("談話室 に送る").disabled).toBe(true);
  expect(screen.queryByText("連絡済み")).toBeNull();
  click("コピー");
  await screen.findByText("コピーしました");
  expect(posts()).toHaveLength(1);
});

it("送り先の権限不足と未接続を区別し、どちらもコピーはできて送信済みにならない", async () => {
  request.mockRejectedValueOnce(error(403, "forbidden"));
  render(page());
  await screen.findByText(/参加権限/);
  type(text);
  click("コピー");
  await screen.findByText("コピーしました");
  expect(screen.queryByText(/使える送り先がありません/)).toBeNull();
  list({});
  click("接続を再確認");
  await screen.findByText(/使える送り先がありません/);
  expect(screen.queryByRole("button", { name: /に送る/ })).toBeNull();
  expect(screen.queryByText("連絡済み")).toBeNull();
  expect(button("コピー").disabled).toBe(false);
  expect(posts()).toHaveLength(0);
});

it("未接続・サーバー未設定・投稿先未設定を区別し、owner とコネクタへ案内してコピーを残す", async () => {
  await open({ discord: { provider: "discord", connected: false, status: "not_configured" }, line: connected("line", null) });
  fireEvent.click(radio(/Slack 未接続/));
  expect(screen.getByText(/このチームでは Slack が未接続.*owner.*コピー/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "コネクタを開く" }).getAttribute("href")).toBe("/t/g/connectors");
  fireEvent.click(radio(/Discord サーバー未設定/));
  expect(screen.getByText(/管理者がサーバーに Discord/)).toBeTruthy();
  fireEvent.click(radio(/LINE 接続済み/));
  expect(screen.getByText(/投稿先が未設定.*owner/)).toBeTruthy();
  expect(primary()).toEqual(["コピー"]);
  click("コピー");
  await screen.findByText("コピーしました");
  expect(posts()).toHaveLength(0);
});

it.each([
  ["slack", slack, "#連絡"], ["discord", discord, "#相談"], ["line", line, "談話室"],
] as const)("%s は空白と上限超過を送る前に止め、上限ちょうどなら送れる", async (name, row, channel) => {
  await open({ [name]: row });
  const send = button(channel + " に送る");
  type(" \n ");
  expect(send.disabled).toBe(true);
  const max = limits[name];
  const boundary = "𠮷" + "あ".repeat(max - (name === "slack" ? 1 : 2));
  type(boundary + "あ");
  expect(send.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain(max + " 文字まで");
  expect(posts()).toHaveLength(0);
  type(boundary);
  expect(screen.queryByRole("alert")).toBeNull();
  request.mockResolvedValueOnce(sent());
  fireEvent.click(send);
  await screen.findByText(/送りました。/);
  expect(message(0).text).toBe(boundary);
});

it.each([
  [409, "line_reconnect_required", /owner が LINE .*再接続/, true],
  [409, "line_destination_changed", /このチームでは LINE が未接続/, true],
  [503, "line_not_configured", /管理者がサーバーに LINE/, true],
  [429, "line_monthly_limit", /月間通数.*管理者/, false],
  [502, "line_request_failed", /owner に投稿先と Bot の権限/, false],
  [400, "message_too_long", /文面を短く/, false],
  [403, "forbidden", /チームの状態と参加権限/, false],
] as const)("送信後の %s %s で直す人と内容を伝え、自動で送り直さない", async (status, code, guidance, blocked) => {
  await open({ line });
  request.mockRejectedValueOnce(error(status, code, { destination: null }));
  click("談話室 に送る");
  await screen.findByText(guidance);
  if (blocked) {
    expect(screen.queryByRole("button", { name: /に送る/ })).toBeNull();
    expect(screen.getByRole("link", { name: "コネクタを開く" })).toBeTruthy();
  }
  click("コピー");
  await screen.findByText("コピーしました");
  expect(posts()).toHaveLength(1);
});

it.each([
  [error(429, "slack_rate_limited", { retry_after: 3 }), 3, true],
  [new ApiError(Response.json({ error: "slack_rate_limited" }, { status: 429, headers: { "Retry-After": "4" } })), 4, true],
  [error(429, "rate_limited"), 60, false],
] as const)("429 では秒数を表示し、待ち時間が終わっても勝手に送らない", async (failure, seconds, recorded) => {
  await open();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T09:00:00+09:00"));
  request.mockRejectedValueOnce(failure);
  await act(async () => { click("#連絡 に送る"); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText(`あと ${seconds} 秒お待ちください。`)).toBeTruthy();
  fireEvent.click(radio(/Discord/));
  fireEvent.click(radio(/Slack/));
  await act(() => vi.advanceTimersByTimeAsync((seconds - 1) * 1000));
  expect(button("#連絡 に送る").disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(button("#連絡 に送る").disabled).toBe(false);
  expect(posts()).toHaveLength(1);
  request.mockResolvedValueOnce(sent());
  await act(async () => { click("#連絡 に送る"); await vi.advanceTimersByTimeAsync(0); });
  expect(message(1).sendId !== message(0).sendId).toBe(recorded);
});

it("一覧の欠落を未接続扱いせず、文面を保って再確認できる", async () => {
  request.mockResolvedValueOnce(Response.json({ owner: true, message_limits: limits, connectors: [slack] }));
  render(page());
  await screen.findByText(/送り先を読み込めませんでした/);
  type(text);
  expect(primary()).toEqual(["コピー"]);
  list({ discord });
  click("接続を再確認");
  await screen.findByRole("button", { name: "#相談 に送る" });
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "文面" }).value).toBe(text);
  expect(posts()).toHaveLength(0);
});

it("送信中に終了した会議でも、押した1通の結果は表示し、再送はできない", async () => {
  await open();
  let finish: (() => void) | undefined;
  request.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(sent()); }));
  click("#連絡 に送る");
  vi.setSystemTime(new Date(meeting.endAt));
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await screen.findByText("終了した会議です。");
  assert(finish);
  finish();
  await screen.findByText("Slack の #連絡 に送りました。");
  expect(primary()).toEqual(["コピー"]);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(posts()).toHaveLength(1);
});

it.each(["停止", "終了"])("チームの停止や会議の終了後もコピーだけはできる %s", async state => {
  const view = await open();
  if (state === "停止") view.rerender(page(true));
  else {
    vi.setSystemTime(new Date(meeting.endAt));
    click("#連絡 に送る");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  }
  await screen.findByText(state === "停止" ? "停止中のチームです。" : "終了した会議です。");
  expect(primary()).toEqual(["コピー"]);
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  expect(posts()).toHaveLength(0);
});
