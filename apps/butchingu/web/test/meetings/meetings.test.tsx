import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, assert, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { MeetingsPage } from "../../src/meetings/MeetingsPage";
import { TeamShell } from "../../src/TeamShell";
import { ApiRequestError } from "../../src/api";
import { meetingRepository, type Meeting, type MeetingData, type MeetingRepository } from "../../src/meetings/meetings";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T09:00:00+09:00"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const members: MeetingData["members"] = [
  { id: "owner", name: "メンバーA", role: "owner" }, { id: "member", name: "メンバーB", role: "member" },
  { id: "author", name: "メンバーC", role: "member" },
];
const meeting: Meeting = {
  groupId: "g", id: "first", createdBy: "author", title: "企画の確認", participantIds: ["member", "author"],
  startAt: "2026-12-19T01:00:00Z", endAt: "2026-12-19T01:45:00Z", meetingUrl: "https://meet.example.invalid/room",
};
const invited: Meeting = { ...meeting, attendance: new Map([["member", null], ["author", "async"]]) };
const later = { ...meeting, id: "later", title: "振り返り", startAt: "2026-12-19T15:30:00Z", endAt: "2026-12-19T16:30:00Z" };
const ended = { ...meeting, id: "ended", title: "朝会", startAt: "2026-12-18T23:30:00Z", endAt: "2026-12-19T00:00:00Z",
  participantIds: [], meetingUrl: null };
const data = (meetings: Meeting[]) => ({ meetings, members, hasMore: false });
function open(meetings: Meeting[] = [meeting], userId = "member", readOnly = false) {
  const repo = {
    load: vi.fn<MeetingRepository["load"]>().mockResolvedValue(data(meetings)), get: vi.fn<MeetingRepository["get"]>(),
    googleImports: vi.fn<MeetingRepository["googleImports"]>().mockResolvedValue(new Set()),
    create: vi.fn<MeetingRepository["create"]>().mockResolvedValue(undefined),
    update: vi.fn<MeetingRepository["update"]>().mockResolvedValue(undefined),
    setAttendance: vi.fn<MeetingRepository["setAttendance"]>().mockResolvedValue(undefined),
    remove: vi.fn<MeetingRepository["remove"]>().mockResolvedValue(undefined),
  };
  render(<MemoryRouter><MeetingsPage groupId="g" userId={userId} repository={repo} readOnly={readOnly} /></MemoryRouter>);
  return repo;
}
const button = (name: string) => screen.getByRole("button", { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("日本時間で今日と明日以降に分け、時刻・参加者・リンクを表示し、終了した会議には無理ぽを出さない", async () => {
  open([later, meeting, ended, { ...meeting, id: "foreign", groupId: "other" }]);
  const today = within(await screen.findByRole("region", { name: "今日・12月19日(土)" }));
  expect(today.getAllByRole("heading", { level: 3 }).map(title => title.textContent)).toEqual(["朝会", "企画の確認"]);
  const past = within(today.getByRole("article", { name: ended.title }));
  expect(past.getByText("08:30〜09:00")).toBeTruthy();
  expect(past.getByText("会議リンクなし")).toBeTruthy();
  expect(past.getByText("参加者なし")).toBeTruthy();
  expect(past.queryByRole("button", { name: "無理ぽ" })).toBeNull();
  const next = within(today.getByRole("article", { name: meeting.title }));
  expect(next.getByText("10:00〜10:45")).toBeTruthy();
  expect(next.getByText("メンバーB（あなた）、")).toBeTruthy();
  expect(next.getByText("メンバーC")).toBeTruthy();
  const link = next.getByRole("link", { name: "会議リンクあり" });
  expect(link.getAttribute("href")).toBe(meeting.meetingUrl);
  expect(link.getAttribute("rel")).toContain("noreferrer");
  expect(next.getByRole("button", { name: "無理ぽ", description: "辞退・日程変更・非同期参加の連絡を作る" })).toBeTruthy();
  expect(next.queryByText("出欠を回答")).toBeNull();
  expect(next.queryByText(/未回答/)).toBeNull();
  const tomorrow = within(screen.getByRole("region", { name: "12月20日(日)" }));
  expect(tomorrow.getByText("00:30〜01:30")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "編集" })).toBeNull();
  expect(button("会議を登録")).toBeTruthy();
});

it("出欠だけをチームに共有し、欠席後も訂正・取り消しができる", async () => {
  const repo = open([invited]);
  const card = await screen.findByRole("article");
  expect(card.textContent).toContain("メンバーB（あなた）・未回答");
  expect(card.textContent).toContain("メンバーC・非同期");
  fireEvent.click(screen.getByText("出欠を回答"));
  const choices = screen.getByRole("group", { name: "自分の出欠" });
  expect(choices.getAttribute("aria-describedby")).toBe(screen.getByText(/チーム全員に出欠だけを共有/).id);
  expect(screen.getByText(/通知は送らず、外部カレンダーや担当も変わりません/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "未回答に戻す" })).toBeNull();
  expect(repo.setAttendance).not.toHaveBeenCalled();
  for (const label of ["欠席", "非同期", "出席", "未回答に戻す"]) {
    fireEvent.click(button(label));
    const answer = label === "未回答に戻す" ? "未回答" : label;
    await waitFor(() => expect(card.textContent).toContain("メンバーB（あなた）・" + answer));
    expect(card.textContent).toContain("メンバーC・非同期");
    if (answer !== "未回答") {
      expect(button(answer).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText("出欠を変更")).toBeTruthy();
    }
  }
  const answers = ["declined", "async", "attending", null];
  expect(repo.setAttendance.mock.calls).toEqual(answers.map((answer, index) => ["g", "first", "member", answer, answers[index - 1] ?? null]));
  expect(repo.update).not.toHaveBeenCalled();
  expect(repo.create).not.toHaveBeenCalled();
  expect(repo.remove).not.toHaveBeenCalled();
  expect(button("無理ぽ")).toBeTruthy();
});

it("保存を待つ間は連打できず、失敗しても確定した回答を保ってやり直せる", async () => {
  const repo = open([{ ...invited, attendance: new Map([["member", "declined"]]) }]);
  fireEvent.click(await screen.findByText("出欠を変更"));
  let rejectSave: (() => void) | undefined;
  repo.setAttendance.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = () => reject(new Error()); }));
  fireEvent.click(button("出席"));
  expect(button("非同期").matches(":disabled")).toBe(true);
  expect(button("未回答に戻す").matches(":disabled")).toBe(true);
  expect(button("欠席").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("非同期"));
  expect(repo.setAttendance).toHaveBeenCalledOnce();
  assert(rejectSave);
  rejectSave();
  expect((await screen.findByRole("alert")).textContent).toContain("出欠を保存できませんでした");
  expect(button("欠席").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("出席"));
  await waitFor(() => expect(button("出席").getAttribute("aria-pressed")).toBe("true"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("再読込後も自分の欠席を訂正でき、他の人の最新の出欠が見える", async () => {
  const repo = open([invited]);
  fireEvent.click(await screen.findByText("出欠を回答"));
  fireEvent.click(button("欠席"));
  await screen.findByText("出欠を変更");
  repo.load.mockResolvedValueOnce(data([{ ...invited, attendance: new Map([["member", "declined"], ["author", "attending"]]) }]));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(screen.getByRole("article").textContent).toContain("メンバーC・出席"));
  fireEvent.click(screen.getByText("出欠を変更"));
  expect(button("欠席").getAttribute("aria-pressed")).toBe("true");
  expect(button("未回答に戻す")).toBeTruthy();
  expect(repo.setAttendance).toHaveBeenCalledOnce();
});

it("保存中に一覧が更新されても、確定後の回答を表示する", async () => {
  const repo = open([invited]);
  let finish: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  repo.setAttendance.mockReturnValueOnce(saving);
  fireEvent.click(await screen.findByText("出欠を回答"));
  fireEvent.click(button("欠席"));
  repo.load.mockResolvedValueOnce(data([{ ...invited }]));
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText("出欠を回答");
  await waitFor(() => expect(repo.load.mock.calls.length).toBeGreaterThan(1));
  await screen.findByText("出欠を保存中");
  if (!screen.queryByRole("group", { name: "自分の出欠" })) fireEvent.click(screen.getByText("出欠を回答"));
  expect(screen.getByRole("group", { name: "自分の出欠" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("非同期"));
  expect(repo.setAttendance).toHaveBeenCalledOnce();
  repo.load.mockResolvedValueOnce(data([{ ...invited, attendance: new Map([["member", "declined"], ["author", "attending"]]) }]));
  await act(async () => { finish(); await saving; });
  await waitFor(() => expect(screen.getByRole("article").textContent).toContain("メンバーB（あなた）・欠席"));
});

it("参加者から外れた場合は保存失敗を知らせ、現在の参加者と回答を読み直す", async () => {
  const repo = open([invited]);
  repo.setAttendance.mockRejectedValueOnce(new ApiRequestError("PUT", 404));
  repo.load.mockResolvedValueOnce(data([{ ...invited, participantIds: ["author"], attendance: new Map([["author", "attending"]]) }]));
  fireEvent.click(await screen.findByText("出欠を回答"));
  fireEvent.click(button("欠席"));
  expect((await screen.findByRole("alert")).textContent).toContain("出欠を保存できませんでした");
  expect((await screen.findByRole("article")).textContent).toContain("メンバーC・出席");
  expect(screen.queryByText(/出欠を(回答|変更)/)).toBeNull();
  expect(button("無理ぽ")).toBeTruthy();
});

it("別のウインドウの Slack で回答したあと、会議に戻ると本人の出欠を読み直す", async () => {
  const repo = open([invited]);
  await screen.findByText("出欠を回答");
  fireEvent(window, new Event("blur"));
  repo.load.mockResolvedValueOnce(data([{ ...invited, attendance: new Map([["member", "async"], ["author", "attending"]]) }]));
  fireEvent(window, new Event("focus"));
  await screen.findByText("メンバーB（あなた）・非同期、");
  expect(screen.getByText("出欠を変更")).toBeTruthy();
  expect(repo.setAttendance).not.toHaveBeenCalled();
});

it("未登録の管理者・参加者なし・終了済み・停止中は出欠操作を出さない", async () => {
  const repo = open([invited, { ...ended, participantIds: ["owner"], attendance: new Map([["owner", "declined"]]) },
    { ...later, participantIds: [] }], "owner");
  await screen.findByText("参加者なし");
  expect(screen.getByRole("article", { name: invited.title }).textContent).toContain("メンバーC・非同期");
  expect(screen.queryByText(/出欠を(回答|変更)/)).toBeNull();
  expect(repo.setAttendance).not.toHaveBeenCalled();
  cleanup();
  open([invited], "member", true);
  expect((await screen.findByRole("article")).textContent).toContain("メンバーC・非同期");
  expect(screen.queryByText(/出欠を(回答|変更)/)).toBeNull();
});

it("前日から続く会議と翌日までの会議を今日に並べ、0時ちょうどに終わった会議を除く", async () => {
  const overnight = { ...meeting, startAt: "2026-12-18T14:30:00Z" };
  const previous = { ...overnight, id: "previous", endAt: "2026-12-18T15:00:00Z" };
  open([{ ...later, startAt: "2026-12-19T14:30:00Z" }, previous, overnight]);
  const today = within(await screen.findByRole("region", { name: "今日・12月19日(土)" }));
  expect(today.getAllByRole("article").map(card => card.querySelector("time")?.textContent))
    .toEqual(["前日23:30〜10:45", "23:30〜翌01:30"]);
  expect(today.getAllByRole("button", { name: "無理ぽ" })).toHaveLength(2);
});

it("空の一覧からメンバーが会議を登録でき、入力不備や保存失敗があればフォームを保つ", async () => {
  const repo = open([]);
  fireEvent.click(await screen.findByRole("button", { name: "会議を登録" }));
  expect(screen.getByRole("dialog", { name: "会議を登録" })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("日付").value).toBe("2026-12-19");
  change("開始", "23:30");
  change("終了", "00:15");
  change("題名", "題".repeat(121));
  expect(button("登録する").matches(":disabled")).toBe(true);
  expect(screen.getByText(/120字/)).toBeTruthy();
  change("題名", "  資料を読む  ");
  expect(button("登録する").matches(":disabled")).toBe(true);
  expect(screen.getByText(/24時間以内/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("翌日に終了"));
  fireEvent.click(screen.getByLabelText("メンバーA"));
  change("会議リンク（任意）", "http://example.invalid");
  expect(button("登録する").matches(":disabled")).toBe(true);
  expect(repo.create).not.toHaveBeenCalled();
  change("会議リンク（任意）", "https://meet.example.invalid");
  repo.create.mockRejectedValueOnce(new Error());
  fireEvent.click(button("登録する"));
  expect((await screen.findByRole("alert")).textContent).toContain("保存できませんでした");
  expect(screen.getByLabelText<HTMLInputElement>("題名").value).toBe("  資料を読む  ");
  repo.load.mockResolvedValueOnce(data([meeting]));
  fireEvent.click(button("登録する"));
  await screen.findByRole("article");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(repo.create).toHaveBeenLastCalledWith("g", {
    title: "資料を読む", startAt: "2026-12-19T14:30:00.000Z", endAt: "2026-12-19T15:15:00.000Z",
    meetingUrl: "https://meet.example.invalid", participantIds: ["owner"],
  });
});

it.each(["owner", "author"])("%s は変更した項目だけ保存し、確認してから削除する", async userId => {
  const repo = open([meeting], userId);
  fireEvent.click(await screen.findByRole("button", { name: "編集" }));
  expect(screen.getByLabelText<HTMLInputElement>("開始").value).toBe("10:00");
  change("終了", "11:00");
  change("会議リンク（任意）", "");
  fireEvent.click(screen.getByLabelText("メンバーB"));
  fireEvent.click(button("保存"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.update).toHaveBeenCalledWith("g", "first", {
    endAt: "2026-12-19T02:00:00.000Z", meetingUrl: null, participantIds: ["author"],
  });
  fireEvent.click(await screen.findByRole("button", { name: "編集" }));
  fireEvent.click(button("削除"));
  fireEvent.click(button("戻る"));
  expect(repo.remove).not.toHaveBeenCalled();
  fireEvent.click(button("削除"));
  repo.load.mockResolvedValueOnce(data([]));
  fireEvent.click(button("削除する"));
  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  expect(repo.remove.mock.calls).toEqual([["g", "first"]]);
});

it("停止中のチームではownerも会議を読めるだけ", async () => {
  open([meeting], "owner", true);
  await screen.findByRole("article");
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});

it("在籍を確認できないときは会議を出さず、再試行と続きの取得ができる", async () => {
  const repo = open([meeting], "missing");
  const retry = await screen.findByRole("button", { name: "再試行" });
  expect(screen.queryByRole("article")).toBeNull();
  const joined = [...members, { id: "missing", name: "メンバーD", role: "member" as const }];
  repo.load.mockResolvedValueOnce({ meetings: [meeting], members: joined, hasMore: true })
    .mockResolvedValueOnce({ meetings: [later], members: joined, hasMore: false });
  fireEvent.click(retry);
  fireEvent.click(await screen.findByRole("button", { name: "さらに表示" }));
  await screen.findByRole("article", { name: later.title });
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(repo.load).toHaveBeenLastCalledWith("g", 1);
});

it("開いたまま終了時刻と東京の0時を迎えても、無理ぽと今日の会議を更新する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T10:44:59+09:00"));
  const repo = open([meeting, later]);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getAllByRole("button", { name: "無理ぽ" })).toHaveLength(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getAllByRole("button", { name: "無理ぽ" })).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync((13 * 60 + 15) * 60_000); });
  expect(screen.getByRole("region", { name: "今日・12月20日(日)" })).toBeTruthy();
  expect(screen.queryByRole("article", { name: meeting.title })).toBeNull();
  expect(repo.load).toHaveBeenCalledTimes(3);
});

function openTeam(path: string, status: "active" | "stopped" = "active") {
  const teams = ["g", "other"].map(id => ({ id, name: `チーム${id}`, join_approval: "none" as const, status }));
  vi.spyOn(meetingRepository, "load").mockResolvedValue(data([meeting]));
  render(<MemoryRouter initialEntries={[path]}>
    <TeamShell userId="member" listTeams={() => Promise.resolve(teams)} onSignOut={() => Promise.resolve()} />
  </MemoryRouter>);
}

it("無理ぽで選んだ会議だけを開き、会議の一覧へ戻れる", async () => {
  const get = vi.spyOn(meetingRepository, "get").mockResolvedValue(meeting);
  openTeam("/t/g/meetings");
  fireEvent.click(await screen.findByRole("button", { name: "無理ぽ" }));
  fireEvent.click(await screen.findByText("AI で下書き（任意）"));
  await screen.findByRole("button", { name: "文面を作る" });
  expect(get.mock.calls).toEqual([["g", "first"]]);
  expect(screen.getByRole("heading", { name: meeting.title })).toBeTruthy();
  expect(screen.getByText(/10:00〜10:45/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "会議", current: "page" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "会議の一覧に戻る" }));
  await screen.findByRole("article");
});

it.each([
  ["active", ended, "終了した会議です。"], ["stopped", meeting, "停止中のチームです。"],
] as const)("%s の直接リンクで終了後と停止中は理由を表示し、一覧へ戻れる", async (status, row, message) => {
  vi.spyOn(meetingRepository, "get").mockResolvedValue(row);
  openTeam(`/t/g/meetings/${row.id}/muripo`, status);
  await screen.findByText(message);
  expect(screen.queryByRole("button", { name: "文面を作る" })).toBeNull();
  expect(screen.getByRole("link", { name: "会議の一覧に戻る" }).getAttribute("href")).toBe("/t/g/meetings");
});

it("削除済みの会議への直接リンクからチームを替えると他チームの一覧に移る", async () => {
  const get = vi.spyOn(meetingRepository, "get").mockRejectedValue(new ApiRequestError("GET", 404));
  openTeam("/t/g/meetings/first/muripo");
  expect((await screen.findByRole("alert")).textContent).toContain("見つかりません");
  expect(screen.queryByText("準備中")).toBeNull();
  fireEvent.click(button("チームを切り替え"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /チームother/ }));
  expect(screen.getByRole("link", { name: "会議", current: "page" }).getAttribute("href")).toBe("/t/other/meetings");
  expect(get).toHaveBeenCalledOnce();
});
