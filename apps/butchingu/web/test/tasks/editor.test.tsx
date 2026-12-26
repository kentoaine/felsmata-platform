import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TaskEditor } from "../../src/tasks/TaskEditor";
import type { Member } from "../../src/teams/members";
import type { Task, TaskRepository } from "../../src/tasks/tasks";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
afterEach(cleanup);
const members: Member[] = [
  { id: "a", name: "メンバーA", role: "owner" },
  { id: "b", name: "メンバーB", role: "member" },
  { id: "c", name: "メンバーC", role: "member" },
];
const team: Task = { id: "task", groupId: "group", kind: "team", title: "資料を確認",
  typeId: "type", status: "todo", startAt: "2026-12-10", dueAt: "2026-12-15", createdBy: "c", assigneeIds: ["b"] };
const importedTeam: Task = { ...team, linkedFmTaskId: "fm-task", linkDirection: "to_felsmata" };
const planNote = "取り込んだあとの題名・期限の変更はこちらには反映されません";
function openEditor(task?: Task, userId = "b", readOnly = false) {
  const repository = {
    share: vi.fn(), unshare: vi.fn(), suggestDistribution: vi.fn(), requestTask: vi.fn(), resolveRequest: vi.fn(),
    load: vi.fn<TaskRepository["load"]>(), create: vi.fn<TaskRepository["create"]>().mockResolvedValue("created"),
    plan: vi.fn<TaskRepository["plan"]>().mockResolvedValue("inbox-task"),
    assign: vi.fn<TaskRepository["assign"]>().mockResolvedValue(undefined),
    update: vi.fn<TaskRepository["update"]>().mockResolvedValue(undefined),
    remove: vi.fn<TaskRepository["remove"]>().mockResolvedValue(undefined),
  };
  const onSaved = vi.fn();
  render(<TaskEditor kind="team" task={task} groupId="group" members={members} userId={userId} readOnly={readOnly}
    types={[{ id: "type", name: "定例", color: "action" }, { id: "docs", name: "文書", color: "blue" }]}
    repository={repository} onSaved={onSaved} onClose={vi.fn()} />);
  return { repository, onSaved };
}

it("作成後の割り当てが途中で失敗したら未保存の担当だけを再送する", async () => {
  const { repository, onSaved } = openEditor();
  repository.assign.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  fireEvent.change(screen.getByLabelText("題名"), { target: { value: "配付物の確認" } });
  fireEvent.click(screen.getByLabelText("メンバーB"));
  fireEvent.click(screen.getByLabelText("メンバーC"));
  fireEvent.click(screen.getByRole("button", { name: "追加する" }));
  expect((await screen.findByRole("alert")).textContent).toContain("一部を保存");
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("team"));
  expect(repository.create).toHaveBeenCalledTimes(1);
  expect(repository.update).not.toHaveBeenCalled();
  expect(repository.assign.mock.calls).toEqual([
    ["group", "created", "b", true], ["group", "created", "c", true], ["group", "created", "c", true],
  ]);
});

it("チームタスクの担当は状態を変更でき、日付は読み取り専用", async () => {
  const { repository, onSaved } = openEditor(team);
  expect(screen.getByLabelText("開始日").matches(":disabled")).toBe(true);
  expect(screen.queryByLabelText("題名")).toBeNull();
  expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
  fireEvent.click(screen.getByLabelText("完了"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("team"));
  expect(repository.update).toHaveBeenCalledWith("group", "task", { status: "done" });
  expect(repository.assign).not.toHaveBeenCalled();
});

it.each([
  { task: team, user: "a" }, { task: importedTeam, user: "c" },
  { task: { ...team, kind: "personal" as const }, user: "c" },
])("編集権限があれば区分を保って題名と種類を変更できる ($task.kind, $user)", async ({ task, user }) => {
  const { repository, onSaved } = openEditor(task, user);
  expect(screen.queryByRole("group", { name: "区分" })).toBeNull();
  const title = screen.getByLabelText("題名");
  for (const value of ["　", "字".repeat(121)]) {
    fireEvent.change(title, { target: { value } });
    expect(screen.getByRole("button", { name: "保存" }).matches(":disabled")).toBe(true);
  }
  fireEvent.change(title, { target: { value: " 議事録の確認 " } });
  fireEvent.click(screen.getByLabelText("文書"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(task.kind));
  expect(repository.update.mock.calls).toEqual([["group", "task", { title: "議事録の確認", typeId: "docs" }]]);
});

it("削除は保存済みの題名で確認し、戻ると編集内容を保つ。失敗したときだけ再試行できる", async () => {
  const { repository, onSaved } = openEditor(team, "a");
  repository.remove.mockRejectedValueOnce(new Error());
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.change(screen.getByLabelText("題名"), { target: { value: "未保存の変更" } });
  click("削除");
  expect(screen.getByRole("dialog", { name: "タスクを削除しますか" }).textContent).toContain(team.title);
  click("戻る");
  expect(screen.getByLabelText<HTMLInputElement>("題名").value).toBe("未保存の変更");
  expect(repository.remove).not.toHaveBeenCalled();
  click("削除");
  click("削除する");
  expect((await screen.findByRole("alert")).textContent).toContain("削除できませんでした");
  expect(onSaved).not.toHaveBeenCalled();
  click("削除する");
  click("削除する");
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("team"));
  expect(repository.remove.mock.calls).toEqual([["group", "task"], ["group", "task"]]);
  expect(repository.update).not.toHaveBeenCalled();
});

it.each([
  { who: "owner", userId: "a", task: team },
  { who: "取り込んだ owner", userId: "a", task: { ...importedTeam, assigneeIds: ["a", "b"] } },
  { who: "取り込んだ作成者", userId: "b", task: { ...importedTeam, createdBy: "b" } },
])("$who はチームタスクの期限と担当を外せる", async ({ task, userId }) => {
  const { repository, onSaved } = openEditor(task, userId);
  fireEvent.change(screen.getByLabelText("期限"), { target: { value: "" } });
  fireEvent.click(screen.getByLabelText("メンバーB"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("team"));
  expect(repository.update).toHaveBeenCalledWith("group", "task", { dueAt: null });
  expect(repository.assign).toHaveBeenCalledWith("group", "task", "b", false);
});

it("自分がグループに出したタスクは状態だけを編集・保存できる", async () => {
  const { repository, onSaved } = openEditor({ ...team, kind: "personal", linkedFmTaskId: "fm-task", linkDirection: "to_group" }, team.createdBy);
  expect(screen.getByRole("heading", { name: team.title })).toBeTruthy();
  expect(screen.getByText("個人 · 定例")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
  expect(screen.queryByLabelText("題名")).toBeNull();
  expect(screen.queryByRole("group", { name: "種類" })).toBeNull();
  for (const label of ["開始日", "期限"]) expect(screen.getByLabelText(label).matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByLabelText("実行中"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("personal"));
  expect(repository.update.mock.calls).toEqual([["group", "task", { status: "doing" }]]);
  expect(repository.assign).not.toHaveBeenCalled();
});

it.each([
  { task: { ...team, kind: "personal" as const }, user: "a", stopped: false },
  { task: team, user: team.createdBy, stopped: true },
])("他の人の個人タスクと停止中のチームの詳細は読むだけ", ({ task, user, stopped }) => {
  openEditor(task, user, stopped);
  expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
  for (const input of screen.getByRole("dialog").querySelectorAll("input")) {
    expect(input.matches(":disabled")).toBe(true);
  }
});

it("担当本人が Inbox に入れる操作を選び、失敗したら保存と独立して再試行できる", async () => {
  const { repository, onSaved } = openEditor(team);
  repository.plan.mockRejectedValueOnce(new Error());
  expect(repository.plan).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "FELSMATA の Inbox に入れる", description: planNote }));
  expect((await screen.findByRole("alert")).textContent).toBe("Inbox に入れられませんでした。");
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect((await screen.findByRole("status")).textContent).toBe("入れました。FELSMATA で確認してください");
  expect(screen.getByText(planNote)).toBeTruthy();
  expect(repository.plan.mock.calls).toEqual([["group", "task"], ["group", "task"]]);
  expect(repository.update).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(onSaved).toHaveBeenCalledWith("team");
});

it.each([
  { task: team, user: "a", stopped: false },
  { task: team, user: "b", stopped: true },
  { task: { ...team, kind: "personal" as const, createdBy: "b" }, user: "b", stopped: false },
  { task: { ...team, status: "done" as const }, user: "b", stopped: false },
])("対象外のタスクには取り込みの操作を表示しない ($user, $task.kind, $task.status, stopped=$stopped)", ({ task, user, stopped }) => {
  openEditor(task, user, stopped);
  expect(screen.queryByRole("button", { name: "FELSMATA の Inbox に入れる" })).toBeNull();
});

it.each(["to_group", "to_felsmata"] as const)("リンク済みなら再取り込みを表示せず、取り込んだ方向だけに案内を表示する (%s)", linkDirection => {
  openEditor({ ...team, linkedFmTaskId: "linked-task", linkDirection });
  expect(screen.getByRole("status").textContent).toBe("入れました。FELSMATA で確認してください");
  expect(screen.queryByRole("button", { name: "FELSMATA の Inbox に入れる" })).toBeNull();
  expect(Boolean(screen.queryByText(planNote))).toBe(linkDirection === "to_felsmata");
});
