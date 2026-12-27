import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TasksPage } from "../../src/tasks/TasksPage";
import type { Task, TaskData, TaskRepository } from "../../src/tasks/tasks";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
afterEach(cleanup);
function openTasks() {
  const dueAt = new Date().toLocaleDateString("sv-SE");
  const inThreeWeeks = new Date();
  inThreeWeeks.setDate(inThreeWeeks.getDate() + 21);
  const task: Task = { id: "one", title: "資料をまとめる", groupId: "g", kind: "team", typeId: "urgent",
    status: "doing", createdBy: "a", dueAt, assigneeIds: ["b"] };
  const data: TaskData = {
    taskLinks: new Map(),
    members: [{ id: "a", name: "メンバーA", role: "owner" }, { id: "b", name: "メンバーB", role: "member" }],
    types: [{ id: "urgent", name: "緊急", color: "lavender" }, { id: "other", name: "その他", color: "text-2" }],
    tasks: [task, { ...task, id: "two", title: "日程を確認する", typeId: "other", dueAt: inThreeWeeks.toLocaleDateString("sv-SE") },
      { ...task, id: "three", title: "会場を決める", status: "todo" },
      { ...task, id: "four", title: "説明文を書く", assigneeIds: [], dueAt: null },
      { ...task, id: "five", title: "質問を集める", kind: "personal", createdBy: "b", assigneeIds: [] },
      { ...task, id: "past", title: "以前の個人タスク", kind: "personal", createdBy: "former" }],
  };
  const repository = {
    load: () => Promise.resolve(data),
    create: vi.fn<TaskRepository["create"]>((groupId, draft) => {
      data.tasks.push({ ...draft, id: "new", groupId, status: "todo", createdBy: "a", assigneeIds: [] });
      return Promise.resolve("new");
    }),
    update: vi.fn(), assign: vi.fn(), share: vi.fn(), unshare: vi.fn(), plan: vi.fn(), suggestDistribution: vi.fn(),
    requestTask: vi.fn(), resolveRequest: vi.fn(), remove: vi.fn(),
  } satisfies TaskRepository;
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={() => Promise.resolve([])} listMeetings={() => Promise.resolve([])} />);
  return repository;
}

it("4つの表示で種類・担当・状態を共有し、同じ詳細を開く", async () => {
  openTasks();
  fireEvent.change(await screen.findByRole("combobox", { name: "種類で絞り込む" }), { target: { value: "urgent" } });
  fireEvent.change(screen.getByLabelText("担当"), { target: { value: "b" } });
  expect(screen.getByRole("option", { name: "実行中 1" })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "状態で絞り込む" }), { target: { value: "doing" } });
  expect(screen.getByText("資料をまとめる")).toBeTruthy();
  for (const name of ["日程を確認する", "会場を決める", "説明文を書く"]) expect(screen.queryByText(name)).toBeNull();
  for (const name of ["リスト", "カレンダー"]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("button", { name, pressed: true })).toBeTruthy();
    for (const title of ["日程を確認する", "会場を決める", "説明文を書く"]) expect(screen.queryByText(title)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /資料をまとめる/ }));
    expect(screen.getByRole("dialog", { name: "資料をまとめる" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "ガントチャート" }));
  fireEvent.click(screen.getByRole("button", { name: "週" }));
  for (const name of ["日程を確認する", "会場を決める", /説明文を書く/]) expect(screen.queryByText(name)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "資料をまとめる" }));
  expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "資料をまとめる" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  fireEvent.click(screen.getByRole("button", { name: "個人" }));
  expect(screen.getByRole("button", { name: "質問を集める" })).toBeTruthy();
  expect(screen.queryByText("資料をまとめる")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "ボード" }));
  expect(screen.getByText("ほかのメンバーの個人タスク")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("担当"), { target: { value: "" } });
  expect(screen.queryByText("以前の個人タスク")).toBeNull();
});

it("期間外と期限未設定のタスクをガントから開けて、件数が目盛りと絞り込みに追従する", async () => {
  openTasks();
  fireEvent.click(await screen.findByRole("button", { name: "ガントチャート" }));
  const notice = "表示期間外のタスク 1件";
  expect(screen.getByText(notice)).toBeTruthy();
  expect(screen.getByText("期限未設定 1件")).toBeTruthy();
  for (const title of ["日程を確認する", "説明文を書く"]) {
    fireEvent.click(screen.getByText(title));
    expect(screen.getByRole("dialog", { name: title })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "週" }));
  expect(screen.queryByText(/表示期間外/)).toBeNull();
  expect(screen.getByRole("button", { name: "日程を確認する" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "日" }));
  expect(screen.getByText(notice)).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "種類で絞り込む" }), { target: { value: "urgent" } });
  expect(screen.queryByText(/表示期間外/)).toBeNull();
});

it("条件をまとめて解除しても選んだ表示を変えない", async () => {
  openTasks();
  fireEvent.click(await screen.findByRole("button", { name: "リスト" }));
  const kinds = screen.getByLabelText<HTMLSelectElement>("種類で絞り込む");
  const states = screen.getByLabelText<HTMLSelectElement>("状態で絞り込む");
  const member = screen.getByLabelText<HTMLSelectElement>("担当");
  fireEvent.change(kinds, { target: { value: "urgent" } });
  fireEvent.change(states, { target: { value: "todo" } });
  fireEvent.change(member, { target: { value: "b" } });
  expect(screen.queryByText("資料をまとめる")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "絞り込みを解除" }));
  expect([kinds.value, states.value, member.value]).toEqual(["", "", ""]);
  expect(screen.getByRole("button", { name: "リスト", pressed: true })).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "タスク一覧" })).getAllByRole("button")).toHaveLength(4);
});

it("空白・121字・逆順の日付を拒み、同日の120字のタスクを作成する", async () => {
  const repository = openTasks();
  fireEvent.click(await screen.findByRole("button", { name: "タスクを追加" }));
  const form = within(screen.getByRole("dialog"));
  const submit = form.getByRole("button", { name: "追加する" });
  const enter = (label: string, value: string) => fireEvent.change(form.getByLabelText(label), { target: { value } });
  for (const value of ["　", "字".repeat(121)]) {
    enter("題名", value);
    expect(submit.hasAttribute("disabled")).toBe(true);
  }
  const title = "𠮷".repeat(120);
  enter("題名", title);
  enter("開始日", "2026-12-11");
  enter("期限", "2026-12-10");
  expect(submit.hasAttribute("disabled")).toBe(true);
  expect(repository.create).not.toHaveBeenCalled();
  enter("期限", "2026-12-11");
  fireEvent.click(submit);
  expect(await screen.findByText(title)).toBeTruthy();
  expect(repository.create).toHaveBeenCalledWith("g", { title, typeId: "urgent", kind: "team", startAt: "2026-12-11", dueAt: "2026-12-11" });
});
