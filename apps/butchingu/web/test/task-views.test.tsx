import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TasksPage } from "../src/TasksPage";
import { taskRepository, type Task, type TaskData } from "../src/tasks";
import { installTestDialog } from "./dialog";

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

async function open(tasks: Task[], readOnly = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2028, 0, 1, 0, 15));
  const data: TaskData = { tasks, taskLinks: new Map(), requests: new Map(),
    types: [{ id: "docs", name: "文書", color: "blue" }],
    members: [{ id: "a", name: "メンバーA", role: "owner" }, { id: "b", name: "メンバーB", role: "member" }] };
  const repository = { ...taskRepository, load: vi.fn().mockResolvedValue(data), share: vi.fn(), update: vi.fn() };
  const myTasks = vi.fn().mockResolvedValue([{ id: "mine", title: "手元の予定", dueAt: null }]);
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={myTasks} readOnly={readOnly} />);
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

it("月をまたぐタスクは期限の日だけに置き、開始のみと日付未設定も開ける", async () => {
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
  expect(screen.queryByRole("button", { name: /資料を確認/ })).toBeNull();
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
  click(/案内を確認/);
  expect(screen.getByRole("dialog", { name: "案内を確認" })).toBeTruthy();
  click("閉じる");
  click("折りたたむ");
  expect(day.queryByRole("button", { name: /案内を確認/ })).toBeNull();
  click("今月");
  expect(screen.getByRole("heading", { name: "2028年1月" })).toBeTruthy();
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
