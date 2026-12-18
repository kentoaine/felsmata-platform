import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TasksPage } from "../src/TasksPage";
import { taskRepository, type Task, type TaskData, type TaskRepository } from "../src/tasks";
import { installTestDialog } from "./dialog";

beforeAll(installTestDialog);
afterEach(cleanup);

const task: Task = { id: "one", title: "会場を決める", groupId: "g", kind: "team", typeId: "k",
  createdBy: "a", status: "todo", assigneeIds: [] };
const two: Task = { ...task, id: "two", title: "資料を書く", status: "doing" };
const three: Task = { ...task, id: "three", title: "日程を決める" };
const offer = { name: "配分を提案" };
const confirm = { name: "この配分にする" };
const guard = { ifUnassigned: true };

function show(tasks = [task, two, three], readOnly = false, userId = "b") {
  const data: TaskData = { tasks, types: [], taskLinks: new Map(), members: [
    { id: "a", name: "メンバーA", role: "owner" }, { id: "b", name: "メンバーB", role: "member" },
  ] };
  const repository = {
    ...taskRepository,
    load: vi.fn<TaskRepository["load"]>().mockResolvedValue(data),
    suggestDistribution: vi.fn<TaskRepository["suggestDistribution"]>().mockResolvedValue([
      { taskId: "two", userId: "a" }, { taskId: "one", userId: "b" }, { taskId: "three", userId: "a" },
    ]),
    assign: vi.fn<TaskRepository["assign"]>().mockResolvedValue(undefined),
  };
  const view = render(<TasksPage groupId="g" userId={userId} readOnly={readOnly} repository={repository}
    myTasks={() => Promise.resolve([])} />);
  return { ...repository, data, ...view };
}

async function open() {
  fireEvent.click(await screen.findByRole("button", offer));
  const dialog = within(screen.getByRole("dialog", { name: "配分を確認" }));
  await dialog.findByRole("button", confirm);
  return dialog;
}

it.each([
  { label: "停止中", tasks: [task], readOnly: true },
  { label: "担当あり", tasks: [{ ...task, assigneeIds: ["a"] }] },
  { label: "完了済み", tasks: [{ ...task, status: "done" as const }] },
  { label: "個人", tasks: [{ ...task, kind: "personal" as const }] },
  { label: "別グループ", tasks: [{ ...task, groupId: "other" }] },
])("$label のとき配分を出さない", async ({ tasks, readOnly }) => {
  const repo = show(tasks, readOnly);
  await screen.findByRole("button", { name: "チーム" });
  expect(screen.queryByRole("button", offer)).toBeNull();
  expect(repo.suggestDistribution).not.toHaveBeenCalled();
});

it("所属がない人には提案を出さない", async () => {
  show([task], false, "former");
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", offer)).toBeNull();
});

it("オーナーはチームでだけ提案を開け、編集して閉じても送信しない", async () => {
  const repo = show([task, two], false, "a");
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  expect(screen.queryByRole("button", offer)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "チーム" }));
  expect(repo.suggestDistribution).not.toHaveBeenCalled();
  const dialog = await open();
  expect(repo.suggestDistribution.mock.calls).toEqual([["g"]]);
  expect(dialog.getAllByRole("combobox").map(row => row.getAttribute("aria-label"))).toEqual(["「資料を書く」の担当", "「会場を決める」の担当"]);
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "a" } });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("一般メンバーが候補の変更と解除を確認したときだけ、残した行を順に追加する", async () => {
  const repo = show();
  const dialog = await open();
  const first = dialog.getByLabelText<HTMLSelectElement>("「資料を書く」の担当");
  expect(first.value).toBe("a");
  fireEvent.change(first, { target: { value: "b" } });
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "" } });
  expect(repo.assign).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", confirm));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.assign.mock.calls).toEqual([["g", "two", "b", true, guard], ["g", "three", "a", true, guard]]);
  expect(repo.load).toHaveBeenCalledTimes(3);
});

it("候補がない行は担当なしで始まり、選んだ人を外すと反映できない", async () => {
  const repo = show([task]);
  repo.suggestDistribution.mockResolvedValue([{ taskId: "one", userId: null }]);
  const dialog = await open();
  const select = dialog.getByRole<HTMLSelectElement>("combobox");
  const button = dialog.getByRole<HTMLButtonElement>("button", confirm);
  expect(select.value).toBe("");
  expect(button.disabled).toBe(true);
  fireEvent.change(select, { target: { value: "b" } });
  expect(button.disabled).toBe(false);
  fireEvent.change(select, { target: { value: "" } });
  expect(button.disabled).toBe(true);
});

it("同じ題名でも期限で区別し、選択数を更新する。期限が変わった行は送らない", async () => {
  const dated = { ...two, title: task.title, dueAt: "2026-12-22" };
  const repo = show([task, dated]);
  const dialog = await open();
  const undated = dialog.getByRole("combobox", { description: "期限なし" });
  const withDate = dialog.getByRole("combobox", { description: "期限 2026-12-22" });
  expect(withDate.getAttribute("aria-label")).toBe(undated.getAttribute("aria-label"));
  fireEvent.change(undated, { target: { value: "" } });
  expect(dialog.getByRole("status").textContent).toBe("1 / 2 件を選択");
  repo.load.mockResolvedValueOnce({ ...repo.data, tasks: [task, { ...dated, dueAt: "2026-12-23" }] });
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByText("変更あり・対象外");
  expect(repo.assign).not.toHaveBeenCalled();
});

it("途中で失敗したら反映済みの行を固定し、残りだけを変更して再試行できる", async () => {
  const repo = show();
  repo.assign.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toContain("1件を反映");
  expect(dialog.getByText("メンバーA・反映済み")).toBeTruthy();
  expect(dialog.queryByLabelText("「資料を書く」の担当")).toBeNull();
  expect(repo.assign).toHaveBeenCalledTimes(2);
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "a" } });
  fireEvent.click(dialog.getByRole("button", { name: "残りを反映" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.assign.mock.calls).toEqual([
    ["g", "two", "a", true, guard], ["g", "one", "b", true, guard], ["g", "one", "a", true, guard], ["g", "three", "a", true, guard],
  ]);
});

it("読み込みの再試行で対象がなくなったら反映を出さない", async () => {
  const repo = show();
  repo.suggestDistribution.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  fireEvent.click(await screen.findByRole("button", offer));
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  await screen.findByText("配分できるタスクはありません。");
  expect(screen.queryByRole("button", confirm)).toBeNull();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("確認中に他の担当が付いた行、完了した行、候補が脱退した行に追加しない", async () => {
  const repo = show();
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, members: repo.data.members.filter(person => person.id === "b"),
    tasks: [{ ...task, assigneeIds: ["a"] }, { ...two, status: "done" }, three] });
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByText("タスクやメンバーが変わった行は外しました。");
  expect(repo.assign).not.toHaveBeenCalled();
  expect(dialog.queryByRole("combobox")).toBeNull();
});

it("通信が途切れても同じ担当を再送しない", async () => {
  const repo = show([task, two]);
  const dialog = await open();
  repo.assign.mockRejectedValueOnce(new Error());
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByRole("alert");
  repo.load.mockResolvedValueOnce({ ...repo.data, tasks: [task, { ...two, assigneeIds: ["a"] }] });
  fireEvent.click(dialog.getByRole("button", { name: "残りを反映" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.assign.mock.calls).toEqual([["g", "two", "a", true, guard], ["g", "one", "b", true, guard]]);
});

it("反映前に所属を確認できなければ送らず、閉じるとタスクを読み直す", async () => {
  const repo = show();
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, members: [] });
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toContain("反映を確認できません");
  expect(repo.assign).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  await screen.findByRole("button", offer);
  expect(repo.load).toHaveBeenCalledTimes(3);
});

it("1件目の反映中は二重送信せず、画面を離れたら次の行を送らない", async () => {
  const repo = show();
  let finish: () => void;
  const sending = new Promise<void>(resolve => { finish = resolve; });
  repo.assign.mockReturnValueOnce(sending);
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  await waitFor(() => expect(repo.assign).toHaveBeenCalledTimes(1));
  expect(dialog.getByRole("button", { name: "反映中" }).matches(":disabled")).toBe(true);
  repo.unmount();
  await act(async () => { finish(); await sending; });
  expect(repo.assign).toHaveBeenCalledTimes(1);
});
