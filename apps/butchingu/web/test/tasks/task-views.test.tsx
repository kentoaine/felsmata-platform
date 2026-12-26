import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TasksPage } from "../../src/tasks/TasksPage";
import type { CalendarMeeting, ListCalendarMeetings } from "../../src/meetings/meetings";
import { taskRepository, type Task, type TaskData } from "../../src/tasks/tasks";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const task: Task = {
  id: "due", groupId: "g", kind: "team", title: "資料を確認", typeId: "docs", status: "doing", createdBy: "a",
  assigneeIds: ["a", "b"], startAt: "2027-12-31", dueAt: "2028-01-01",
};
const startOnly = { ...task, id: "start", title: "表を作成", startAt: "2028-01-02", dueAt: null };
const undated = { ...startOnly, id: "undated", title: "方針を相談", startAt: null };
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

async function open(tasks: Task[], readOnly = false, listMeetings: ListCalendarMeetings = () => Promise.resolve([])) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2028, 0, 1, 0, 15));
  const data: TaskData = { tasks, taskLinks: new Map(), requests: new Map(),
    types: [{ id: "docs", name: "文書", color: "blue" }],
    members: [{ id: "a", name: "メンバーA", role: "owner" }, { id: "b", name: "メンバーB", role: "member" }] };
  const repository = { ...taskRepository, load: vi.fn().mockResolvedValue(data), share: vi.fn(), update: vi.fn() };
  const myTasks = vi.fn().mockResolvedValue([{ id: "mine", title: "手元の予定", dueAt: null }]);
  render(<TasksPage groupId="g" userId="a" repository={repository} listMeetings={listMeetings} myTasks={myTasks} readOnly={readOnly} />);
  await screen.findByRole("button", { name: "カレンダー" });
  return { repository, myTasks };
}

it("表示ボタンは左右キーで一周でき、選択とフォーカスが一致する", async () => {
  await open([task]);
  const board = screen.getByRole("button", { name: "ボード", pressed: true });
  board.focus();
  fireEvent.keyDown(board, { key: "ArrowLeft" });
  const calendar = screen.getByRole("button", { name: "カレンダー", pressed: true });
  expect(document.activeElement).toBe(calendar);
  fireEvent.keyDown(calendar, { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "ボード", pressed: true }));
});

it("タスクが空のガントは格子の代わりに追加の入口を表示し、いつもの編集画面を開く", async () => {
  await open([]);
  click("ガントチャート");
  const chart = within(screen.getByRole("region", { name: "タスクのガントチャート" }));
  expect(chart.getByText("表示するタスクはありません。")).toBeTruthy();
  expect(chart.queryByRole("region", { name: "担当別の日程" })).toBeNull();
  fireEvent.click(chart.getByRole("button", { name: "タスクを追加" }));
  expect(screen.getByRole("dialog", { name: "タスクを追加" })).toBeTruthy();
});

it("停止中の空のガントにはタスク追加の操作を出さない", async () => {
  await open([], true);
  click("ガントチャート");
  expect(screen.getByText("表示するタスクはありません。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "タスクを追加" })).toBeNull();
});

it("ガントの期間を前後に送り、表示を切り替えても週の目盛りと期間を保つ", async () => {
  await open([{ ...task, startAt: "2028-01-10", dueAt: "2028-01-12" }]);
  click("ガントチャート");
  const row = () => within(screen.getByRole("group", { name: "メンバーA（あなた）" }));
  expect(row().queryByRole("button", { name: task.title })).toBeNull();
  click("次の期間");
  expect(screen.getByText("2028/01/10 〜 2028/01/23")).toBeTruthy();
  expect(screen.queryByRole("time", { current: "date" })).toBeNull();
  expect(row().getByRole("button", { name: task.title })).toBeTruthy();
  click("週");
  click("リスト");
  click("ガントチャート");
  expect(screen.getByText("2028/01/10 〜 2028/02/20")).toBeTruthy();
  click("前の期間");
  expect(screen.getByText("2027/11/29 〜 2028/01/09")).toBeTruthy();
  click("今週");
  expect(screen.getByRole("time", { current: "date" }).textContent).toContain("12/27");
});

it("ガントの左右キーで期間をずらし、取り消しと保存を選べる", async () => {
  const { repository } = await open([task]);
  click("ガントチャート");
  const bar = within(screen.getByRole("group", { name: "メンバーA（あなた）" })).getByRole("button", { name: task.title });
  bar.focus();
  fireEvent.keyDown(bar, { key: "ArrowLeft" });
  expect(screen.getByRole("status").textContent).toContain("2027-12-30 〜 2027-12-31");
  fireEvent.keyDown(bar, { key: "Escape" });
  expect(screen.queryByText(/2027-12-30/)).toBeNull();
  fireEvent.keyDown(bar, { key: "ArrowRight" });
  fireEvent.keyDown(bar, { key: "ArrowRight" });
  fireEvent.keyDown(bar, { key: "Enter" });
  expect(document.activeElement).toBe(screen.getByLabelText("開始日"));
  expect(screen.getByLabelText<HTMLInputElement>("開始日").value).toBe("2028-01-02");
  expect(screen.getByLabelText<HTMLInputElement>("期限").value).toBe("2028-01-03");
  expect(repository.update).not.toHaveBeenCalled();
  click("保存");
  await screen.findByRole("button", { name: "ガントチャート", pressed: true });
  expect(repository.update.mock.calls).toEqual([["g", "due", { startAt: "2028-01-02", dueAt: "2028-01-03" }]]);
});

it("期限だけの印はドラッグ後も開始日を設けず、キャンセルした操作は保存しない", async () => {
  const { repository } = await open([{ ...task, startAt: null, assigneeIds: [] }]);
  click("ガントチャート");
  const bar = screen.getByRole("button", { name: task.title });
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 150, 44));
  Object.defineProperty(bar, "setPointerCapture", { value: vi.fn() });
  const start = { pointerId: 1, button: 0, clientX: 100 };
  fireEvent.pointerDown(bar, start);
  fireEvent.pointerMove(bar, { ...start, clientX: 200 });
  expect(screen.getByRole("status").textContent).toContain("期限 2028-01-03");
  fireEvent.pointerCancel(bar, start);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.pointerDown(bar, start);
  fireEvent.pointerUp(bar, { ...start, clientX: 50 });
  expect(document.activeElement).toBe(screen.getByLabelText("期限"));
  expect(screen.getByLabelText<HTMLInputElement>("開始日").value).toBe("");
  expect(screen.getByLabelText<HTMLInputElement>("期限").value).toBe("2027-12-31");
  click("閉じる");
  expect(repository.update).not.toHaveBeenCalled();
});

it.each([
  { readOnly: true, row: task },
  { readOnly: false, row: { ...task, kind: "personal" as const, createdBy: "b" } },
  { readOnly: false, row: { ...task, kind: "personal" as const, linkDirection: "to_group" as const } },
])("編集できない帯は移動せず詳細だけを開く ($row.kind, 停止=$readOnly)", async ({ readOnly, row }) => {
  const { repository } = await open([row], readOnly);
  click("ガントチャート");
  if (row.kind === "personal") click("個人");
  const [bar] = screen.getAllByRole("button", { name: row.title });
  if (!bar) throw new Error("タスクがありません");
  fireEvent.keyDown(bar, { key: "ArrowRight" });
  fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: 100 });
  fireEvent.pointerUp(bar, { pointerId: 1, clientX: 200 });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(bar);
  expect(screen.getByLabelText<HTMLInputElement>("開始日").value).toBe(task.startAt);
  expect(screen.getByLabelText("開始日").matches(":disabled")).toBe(true);
  expect(repository.update).not.toHaveBeenCalled();
});

it("月をまたぐタスクを開始日から期限まで置き、開始のみと日付未設定も開ける", async () => {
  await open([undated, startOnly, task]);
  click("カレンダー");
  expect(screen.getByRole("heading", { name: "2028年1月" })).toBeTruthy();
  const first = within(screen.getByRole("group", { name: "2028-01-01" }));
  expect(first.getByRole("time", { current: "date" }).textContent).toContain("土");
  expect(first.getByRole("button", { name: /資料を確認、期限 2028-01-01/ })).toBeTruthy();
  click(/表を作成、開始 2028-01-02/);
  const editor = within(screen.getByRole("dialog", { name: "表を作成" }));
  expect(editor.getByLabelText<HTMLInputElement>("開始日").value).toBe("2028-01-02");
  expect(editor.getByLabelText<HTMLInputElement>("期限").value).toBe("");
  click("閉じる");
  click("前の月");
  expect(screen.getByRole("heading", { name: "2027年12月" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /資料を確認、開始 2027-12-31/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /資料を確認、期限/ })).toBeNull();
  click("方針を相談");
  expect(screen.getByRole("dialog", { name: "方針を相談" })).toBeTruthy();
});

it("うるう日の3件目を展開して開き、ほかの表示を経ても選んだ月に戻る", async () => {
  const titles = ["日程を決定", "候補を比較", "案内を確認"];
  await open(titles.map((title, i) => ({ ...task, id: String(i), title, dueAt: "2028-02-29" })));
  click("カレンダー");
  click("次の月");
  click("リスト");
  click("カレンダー");
  const day = within(screen.getByRole("group", { name: "2028-02-29" }));
  expect(day.queryByRole("button", { name: /案内を確認/ })).toBeNull();
  const more = day.getByRole("button", { name: "ほか1件", expanded: false });
  more.focus();
  fireEvent.click(more);
  expect(document.activeElement).toBe(more);
  fireEvent.click(day.getByRole("button", { name: /案内を確認、期限/ }));
  expect(screen.getByRole("dialog", { name: "案内を確認" })).toBeTruthy();
  click("閉じる");
  click("折りたたむ");
  expect(day.queryByRole("button", { name: /案内を確認/ })).toBeNull();
  click("今月");
  expect(screen.getByRole("heading", { name: "2028年1月" })).toBeTruthy();
});

it("月全体にかかるタスクを各日から開けて、日付のないものと区別する", async () => {
  await open([{ ...task, dueAt: "2028-02-02" }, undated]);
  click("カレンダー");
  expect(screen.getAllByRole("button", { name: /資料を確認、期間中/ })).toHaveLength(31);
  click(/資料を確認、期間中 2028-01-16/);
  expect(screen.getByLabelText<HTMLInputElement>("開始日").value).toBe("2027-12-31");
  expect(screen.getByLabelText<HTMLInputElement>("期限").value).toBe("2028-02-02");
  click("閉じる");
  expect(screen.getByText("日付未設定 1件")).toBeTruthy();
});

const meeting: CalendarMeeting = {
  id: "m", groupId: "g", title: "企画会議", startAt: "2027-12-31T14:30:00Z", endAt: "2027-12-31T15:30:00Z",
};

it("会議は日本時間で日をまたいで表示し、深夜0時に終了した会議は翌日に入れない", async () => {
  const list = vi.fn<ListCalendarMeetings>().mockResolvedValue([
    meeting, { ...meeting, id: "late", title: "分担会議", startAt: "2028-01-01T14:30:00Z", endAt: "2028-01-01T15:00:00Z" },
    { ...meeting, groupId: "other", title: "別チーム" },
  ]);
  await open([task], false, list);
  expect(list).not.toHaveBeenCalled();
  click("カレンダー");
  const day = within(screen.getByRole("group", { name: "2028-01-01" }));
  expect((await day.findByText("企画会議")).parentElement?.textContent).toContain("前日23:30〜00:30");
  expect(day.getByRole("button", { name: /資料を確認、期限/ })).toBeTruthy();
  expect(day.queryByText("別チーム")).toBeNull();
  fireEvent.click(day.getByRole("button", { name: "ほか1件" }));
  expect(day.getByText("分担会議")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "2028-01-02" })).queryByText("分担会議")).toBeNull();
  click("前の月");
  expect((await screen.findByText("企画会議")).parentElement?.textContent).toContain("23:30〜翌00:30");
  expect(list.mock.calls.map(([group, range]) => [group, range])).toEqual([
    ["g", { from: "2028-01-01", to: "2028-02-01" }], ["g", { from: "2027-12-01", to: "2028-01-01" }],
  ]);
  click("個人");
  expect(screen.queryByText("企画会議")).toBeNull();
  click("次の月");
  expect(list).toHaveBeenCalledTimes(2);
});

it("会議の取得に失敗してもタスクを開ける。月を移動すると古い応答を反映しない", async () => {
  let finish: (items: CalendarMeeting[]) => void;
  const pending = new Promise<CalendarMeeting[]>(resolve => { finish = resolve; });
  const list = vi.fn<ListCalendarMeetings>().mockRejectedValueOnce(new Error())
    .mockReturnValueOnce(pending).mockResolvedValue([meeting]);
  await open([task], false, list);
  click("カレンダー");
  await screen.findByRole("alert");
  click(/資料を確認、期限/);
  click("閉じる");
  click("会議を再読み込み");
  click("前の月");
  expect(await screen.findByText("企画会議")).toBeTruthy();
  expect(list.mock.calls[1]?.[2].aborted).toBe(true);
  await act(async () => { finish([{ ...meeting, title: "前の応答" }]); await pending; });
  expect(screen.queryByText("前の応答")).toBeNull();
  expect(screen.getByText("企画会議")).toBeTruthy();
});

it("リストは日付順で複数担当を1行にまとめ、停止中はどの表示でも個人の内容を取得・共有しない", async () => {
  const { repository, myTasks } = await open([undated, startOnly, task, { ...task, id: "private", kind: "personal", title: "個人用のメモ" }], true);
  click("リスト");
  const rows = within(screen.getByRole("list", { name: "タスク一覧" })).getAllByRole("button");
  expect(rows.map(row => row.textContent)).toEqual([expect.stringMatching(/^資料を確認/), expect.stringMatching(/^表を作成/), expect.stringMatching(/^方針を相談/)]);
  expect(rows[0]?.textContent).toContain("メンバーA（あなた）、メンバーB");
  for (const view of ["リスト", "カレンダー", "ガントチャート", "ボード"]) {
    click(view);
    expect(screen.queryByText("個人用のメモ")).toBeNull();
    const section = view === "ガントチャート" ? within(screen.getByRole("group", { name: "メンバーA（あなた）" })) : screen;
    fireEvent.click(section.getByRole("button", { name: /資料を確認/ }));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "保存" })).toBeNull();
    click("閉じる");
  }
  expect(myTasks).not.toHaveBeenCalled();
  expect(repository.load).toHaveBeenCalledTimes(1);
  expect(repository.share).not.toHaveBeenCalled();
  expect(repository.update).not.toHaveBeenCalled();
});
