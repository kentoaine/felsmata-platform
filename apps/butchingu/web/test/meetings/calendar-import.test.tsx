import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { MeetingsPage } from "../../src/meetings/MeetingsPage";
import { apiRequest, ApiRequestError } from "../../src/api";
import { calendarSignIn, returningToMeetings, CalendarAccountError } from "../../src/auth/calendar-oauth";
import { readGoogleCalendar, type CalendarMeeting } from "../../src/meetings/google-calendar";
import { meetingRepository, type MeetingRepository } from "../../src/meetings/meetings";
import { installTestDialog } from "../dialog";

vi.mock("../../src/api", { spy: true });
vi.mock("../../src/auth/calendar-oauth", { spy: true });
vi.mock("../../src/meetings/google-calendar", () => ({ readGoogleCalendar: vi.fn() }));
const request = vi.mocked(apiRequest);
const read = vi.mocked(readGoogleCalendar);
const base = "/v1/groups/g/meetings";
const selected = "a".repeat(64);
const other = "b".repeat(64);
const draft = {
  title: "企画", startAt: "2026-12-19T00:00:00Z", endAt: "2026-12-19T00:30:00Z",
  meetingUrl: "https://meet.example.invalid/room", participantIds: [],
};
const rows: CalendarMeeting[] = [
  { key: selected, reason: "", draft }, { key: other, reason: "", draft: { ...draft, title: "個人の予定" } },
  { key: "c".repeat(64), reason: "", draft: { ...draft, title: "定例" } },
  { key: "d".repeat(64), reason: "題名がありません", draft: { ...draft, title: "" } },
  { key: "e".repeat(64), reason: "会議リンクの形式が正しくありません", draft: { ...draft, title: "面談" } },
];
const imports = (...keys: string[]) => Response.json({ google_event_keys: keys });
function open(googleLogin = true, readOnly = false) {
  const load = vi.fn<MeetingRepository["load"]>().mockResolvedValue({
    members: [{ id: "me", name: "あなた", role: "member" }], meetings: [], hasMore: false,
  });
  render(<MemoryRouter><MeetingsPage groupId="g" userId="me" teamName="制作" googleLogin={googleLogin}
    readOnly={readOnly} repository={{ ...meetingRepository, load }} /></MemoryRouter>);
  return load;
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const choice = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const start = "Google カレンダーから読み込む";
beforeAll(installTestDialog);
beforeEach(() => {
  vi.mocked(returningToMeetings).mockReturnValue(true);
  request.mockResolvedValueOnce(imports("c".repeat(64)));
  read.mockResolvedValue(rows);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("すべて未選択で開き、登録済み・不正な予定は選べず、選んだ1件だけを元の利用者で送る", async () => {
  const load = open();
  await screen.findByText("企画");
  expect(screen.getByText(/題名・日時・会議リンクを「制作」で共有/)).toBeTruthy();
  expect(screen.getAllByRole<HTMLInputElement>("checkbox").every(box => !box.checked)).toBe(true);
  expect(choice(/定例.*登録済み/).disabled).toBe(true);
  expect(choice(/題名がありません/).disabled).toBe(true);
  expect(choice(/面談.*リンクの形式/).disabled).toBe(true);
  expect(button("選んだ予定を登録").disabled).toBe(true);
  fireEvent.click(choice(/個人の予定/));
  fireEvent.click(choice(/企画/));
  fireEvent.click(choice(/個人の予定/));
  expect(request.mock.calls).toEqual([[base + "/google-imports"]]);
  request.mockResolvedValueOnce(Response.json({ id: "meeting" }));
  fireEvent.click(button("選んだ1件を登録"));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request.mock.calls.slice(1)).toEqual([[base, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: draft.title, start_at: draft.startAt, end_at: draft.endAt,
      meeting_url: draft.meetingUrl, google_event_key: selected }),
  }, "me"]]);
});

it("一部の登録が失敗しても、登録済みを除いて再試行できる", async () => {
  const load = open();
  await screen.findByText("企画");
  fireEvent.click(choice(/企画/));
  fireEvent.click(choice(/個人の予定/));
  request.mockResolvedValueOnce(new Response()).mockRejectedValueOnce(new ApiRequestError("POST", 502))
    .mockResolvedValueOnce(imports(selected)).mockResolvedValueOnce(new Response());
  fireEvent.click(button("選んだ2件を登録"));
  await screen.findByRole("alert");
  expect(choice(/企画.*登録済み/).disabled).toBe(true);
  expect(choice(/個人の予定/).checked).toBe(true);
  fireEvent.click(button("選んだ1件を登録"));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(request.mock.calls.filter(([path]) => path === base).map(([, init]) => typeof init?.body === "string" && init.body.includes(selected)))
    .toEqual([true, false, false]);
});

it("同時に登録された予定は再照合して無効にし、閉じると会議を読み直す", async () => {
  const load = open();
  await screen.findByText("企画");
  fireEvent.click(choice(/企画/));
  request.mockRejectedValueOnce(new ApiRequestError("POST", 409)).mockResolvedValueOnce(imports(selected));
  fireEvent.click(button("選んだ1件を登録"));
  await waitFor(() => expect(choice(/企画.*登録済み/).disabled).toBe(true));
  expect(button("選んだ予定を登録").disabled).toBe(true);
  fireEvent.click(button("閉じる"));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});

it("認可を開始できない場合に手入力を続けられる", async () => {
  vi.mocked(returningToMeetings).mockReturnValue(false);
  vi.mocked(calendarSignIn).mockRejectedValueOnce(new Error());
  open();
  fireEvent.click(await screen.findByRole("button", { name: start }));
  await screen.findByRole("alert");
  expect(calendarSignIn).toHaveBeenCalledExactlyOnceWith("g", "me");
  expect(button("会議を登録").disabled).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it.each([[false, false], [true, true]])("Google 以外のログインと停止中のチームでは開始しない (%#)", async (google, stopped) => {
  open(google, stopped);
  if (stopped) await screen.findByText("会議はありません");
  else await screen.findByText(/Google でログインしたときに使えます/);
  expect(screen.queryByRole("button", { name: start })).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("認証が別人なら一覧を出さず、読み込みをやり直せる", async () => {
  read.mockRejectedValueOnce(new CalendarAccountError());
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("一致しません");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(button("閉じる"));
  expect(button(start)).toBeTruthy();
  expect(request).toHaveBeenCalledOnce();
});

it("対象の予定がなければ登録操作を出さない", async () => {
  read.mockResolvedValueOnce([]);
  open();
  await screen.findByText("時間指定の予定はありません。");
  expect(screen.queryByRole("button", { name: /選んだ/ })).toBeNull();
});

it("登録済みの一覧が不正なら予定を読まずに閉じられる", async () => {
  request.mockReset().mockResolvedValueOnce(imports("raw"));
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("登録済みの会議を確認できません");
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(button("閉じる"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("読み込みを閉じたときは後続の取得を中止する", async () => {
  read.mockImplementationOnce((_group, _user, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve([]), { once: true });
  }));
  open();
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  fireEvent.click(button("閉じる"));
  expect(read.mock.calls[0]?.[2].aborted).toBe(true);
  expect(request.mock.calls).toEqual([[base + "/google-imports"]]);
});
