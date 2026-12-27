import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../src/api";
import { TasksPage } from "../../src/tasks/TasksPage";
import { taskRepository, type Task, type TaskData, type TaskRepository, type TaskRequest } from "../../src/tasks/tasks";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
afterEach(cleanup);

const task: Task = {
  id: "one", groupId: "g", title: "順番を決める", dueAt: "2026-12-28", kind: "team", typeId: "k",
  createdBy: "a", status: "todo", assigneeIds: [],
};
const pending: TaskRequest = { id: "r", taskId: task.id, userId: "b", requestedBy: "a" };
const data: TaskData = {
  tasks: [task], types: [], taskLinks: new Map(), requests: new Map([[task.id, pending]]),
  members: [
    { id: "a", name: "メンバーA", role: "member" }, { id: "b", name: "メンバーB", role: "member" },
    { id: "c", name: "メンバーC", role: "owner" },
  ],
};
function show(userId = "b", initial = data, readOnly = false) {
  const repository = {
    ...taskRepository,
    load: vi.fn<TaskRepository["load"]>().mockResolvedValue(initial),
    requestTask: vi.fn<TaskRepository["requestTask"]>().mockResolvedValue(undefined),
    resolveRequest: vi.fn<TaskRepository["resolveRequest"]>().mockResolvedValue(undefined),
    suggestDistribution: vi.fn<TaskRepository["suggestDistribution"]>().mockResolvedValue({ suggestions: [{ taskId: task.id, userId: "b" }] }),
    assign: vi.fn<TaskRepository["assign"]>().mockResolvedValue(undefined),
  };
  const view = render(<TasksPage groupId="g" userId={userId} readOnly={readOnly} repository={repository} myTasks={() => Promise.resolve([])} />);
  return { ...repository, ...view };
}
const requests = { name: "タスクの依頼" };
const button = (name: string) => screen.getByRole("button", { name });

it.each([
  { action: "引き受ける", status: "accepted", message: "引き受けました。", assigned: ["b"] },
  { action: "今回は見送る", status: "declined", message: "今回は見送りました。", assigned: [] },
])("候補本人が理由を入力せず、モーダルを開かずに「$action」を選べる", async ({ action, status, message, assigned }) => {
  const repo = show();
  const section = within(await screen.findByRole("region", requests));
  expect(section.getByText(/メンバーAからの依頼/)).toBeTruthy();
  expect(section.getByText("期限 2026-12-28")).toBeTruthy();
  expect(section.getByText(/理由はいりません/)).toBeTruthy();
  expect(section.queryByRole("textbox")).toBeNull();
  expect(section.queryByRole("button", { name: "依頼を撤回" })).toBeNull();
  expect(screen.queryByRole("button", { name: "配分を提案" })).toBeNull();
  expect(screen.getByText("返答待ち 1件")).toBeTruthy();
  expect(screen.getByText("担当なし・返答待ち")).toBeTruthy();
  expect(repo.resolveRequest).not.toHaveBeenCalled();
  repo.load.mockResolvedValueOnce({ ...data, tasks: [{ ...task, assigneeIds: assigned }], requests: new Map() });
  fireEvent.click(section.getByRole("button", { name: action }));
  await screen.findByText(message);
  expect(repo.resolveRequest.mock.calls).toEqual([["g", pending, status]]);
  expect(repo.assign).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("region", requests)).toBeNull();
  if (assigned.length) expect(await screen.findByRole("img", { name: "メンバーB（あなた）" })).toBeTruthy();
  else expect(await screen.findByRole("button", { name: "配分を提案" })).toBeTruthy();
});

it("未割当の内訳を、これから依頼する件と返答待ちの件に分ける", async () => {
  show("b", { ...data, tasks: [task, { ...task, id: "two", title: "図を描く" }] });
  await screen.findByRole("button", { name: "配分を提案", description: "未依頼 1件・返答待ち 1件" });
  expect(screen.queryByText("チーム全体の未割当 2件")).toBeNull();
});

it("依頼元は撤回だけを選べる。返答待ちはガントチャートでも本人の担当に数えない", async () => {
  const repo = show("a");
  await screen.findByRole("region", requests);
  expect(screen.queryByRole("button", { name: "引き受ける" })).toBeNull();
  expect(screen.queryByRole("button", { name: "今回は見送る" })).toBeNull();
  fireEvent.click(button("ガントチャート"));
  expect(screen.getByText(/メンバーBの返答待ち/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("担当"), { target: { value: "b" } });
  expect(screen.queryByRole("button", { name: task.title })).toBeNull();
  repo.load.mockResolvedValueOnce({ ...data, requests: new Map() });
  fireEvent.click(button("依頼を撤回"));
  await screen.findByText("依頼を撤回しました。");
  expect(repo.resolveRequest.mock.calls).toEqual([["g", pending, "withdrawn"]]);
  expect(repo.assign).not.toHaveBeenCalled();
});

it("チームオーナーも他人の依頼に返答・撤回できず、同じタスクを重ねて依頼できない", async () => {
  const repo = show("c");
  await screen.findByText("担当なし・返答待ち");
  expect(screen.queryByRole("region", requests)).toBeNull();
  expect(screen.queryByRole("button", { name: "配分を提案" })).toBeNull();
  expect(repo.resolveRequest).not.toHaveBeenCalled();
});

it("自分が受けた依頼は個人画面には出さず、チームの絞り込みで見失わない", async () => {
  show();
  await screen.findByRole("region", requests);
  fireEvent.change(screen.getByLabelText("担当"), { target: { value: "b" } });
  expect(screen.getByRole("region", requests)).toBeTruthy();
  fireEvent.click(button("個人"));
  expect(screen.queryByRole("region", requests)).toBeNull();
  fireEvent.click(button("チーム"));
  expect(screen.getByRole("region", requests)).toBeTruthy();
});

it("自分が返す依頼と自分が送った依頼を絞り込んでも、依頼欄と実際の担当は変わらない", async () => {
  const outgoing = { ...task, id: "sent", title: "図を描く" };
  const unrelated = { ...task, id: "other", title: "案をまとめる" };
  const repo = show("b", { ...data, tasks: [task, outgoing, unrelated], requests: new Map([
    [task.id, pending],
    [outgoing.id, { ...pending, id: "r2", taskId: outgoing.id, requestedBy: "b", userId: "c" }],
    [unrelated.id, { ...pending, id: "r3", taskId: unrelated.id, userId: "c" }],
  ]) });
  await screen.findByRole("region", requests);
  fireEvent.click(button("自分の返答待ち 1"));
  fireEvent.click(button("リスト"));
  const list = within(screen.getByRole("list", { name: "タスク一覧" }));
  expect(list.getByRole("button", { name: /順番を決める.*担当なし・返答待ち/ })).toBeTruthy();
  expect(list.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(button("相手の返答待ち 1"));
  expect(list.getByRole("button", { name: /図を描く/ })).toBeTruthy();
  expect(list.getAllByRole("button")).toHaveLength(1);
  expect(button("引き受ける")).toBeTruthy();
  expect(button("依頼を撤回")).toBeTruthy();
  fireEvent.click(button("相手の返答待ち 1"));
  expect(list.getAllByRole("button")).toHaveLength(3);
  expect(repo.assign).not.toHaveBeenCalled();
  expect(repo.resolveRequest).not.toHaveBeenCalled();
  expect(repo.requestTask).not.toHaveBeenCalled();
});

it.each([
  { label: "停止", initial: data, readOnly: true },
  { label: "退会", initial: { ...data, members: data.members.filter(person => person.id !== "a") } },
  { label: "完了", initial: { ...data, tasks: [{ ...task, status: "done" as const }] } },
  { label: "他チーム", initial: { ...data, tasks: [{ ...task, groupId: "x" }] } },
  { label: "他の担当", initial: { ...data, tasks: [{ ...task, assigneeIds: ["c"] }] } },
])("古い依頼は表示しない $label", async ({ initial, readOnly }) => {
  show("b", initial, readOnly);
  await screen.findByRole("button", { name: "チーム" });
  expect(screen.queryByRole("region", requests)).toBeNull();
  expect(screen.queryByRole("button", { name: /自分の返答待ち/ })).toBeNull();
});

it.each([
  { status: 409, message: /タスクが変わった/ },
  { status: 403, message: /参加権限/ },
  { status: 502, message: /更新を確認できません/ },
])("更新を確認できないときは成功を表示せず一覧を取得し直す $status", async ({ status, message }) => {
  const repo = show();
  await screen.findByRole("region", requests);
  repo.resolveRequest.mockRejectedValueOnce(new ApiRequestError("PATCH", status));
  repo.load.mockResolvedValueOnce({ ...data, requests: new Map() });
  fireEvent.click(button("引き受ける"));
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
  await screen.findByRole("button", { name: "配分を提案" });
  expect(screen.queryByText("引き受けました。")).toBeNull();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("送信中は別の返答も二重操作も受け付けない", async () => {
  const repo = show();
  await screen.findByRole("region", requests);
  let finish: () => void = () => undefined;
  repo.resolveRequest.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  fireEvent.click(button("引き受ける"));
  expect(button("今回は見送る").matches(":disabled")).toBe(true);
  fireEvent.click(button("引き受ける"));
  fireEvent.click(button("今回は見送る"));
  expect(repo.resolveRequest).toHaveBeenCalledTimes(1);
  finish();
  await screen.findByText("引き受けました。");
});

it.each(["更新", "再表示"])("未割当ゼロから%sで依頼を受け取り、本人以外は回答できない", async trigger => {
  const repo = show("b", { ...data, tasks: [], requests: undefined });
  const refresh = await screen.findByRole("button", { name: "依頼を更新" });
  repo.load.mockResolvedValueOnce(data);
  if (trigger === "更新") fireEvent.click(refresh);
  else fireEvent(document, new Event("visibilitychange"));
  await screen.findByRole("region", requests);
  expect(button("引き受ける")).toBeTruthy();
  expect(repo.resolveRequest).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("同名の依頼を開始日と種類で区別し、担当を直接変更する前に影響を伝える", async () => {
  const second = { ...task, id: "two", startAt: "2026-12-27", typeId: "l" };
  const repo = show("b", {
    ...data, tasks: [task, second],
    types: [{ id: "k", name: "資料", color: "blue" }, { id: "l", name: "会議", color: "action" }],
    requests: new Map([[task.id, pending], [second.id, { ...pending, id: "r2", taskId: second.id }]]),
  });
  const section = within(await screen.findByRole("region", requests));
  expect(section.getByRole("group", { name: /資料 · 開始日なし/ })).toBeTruthy();
  expect(section.getByRole("group", { name: /会議 · 開始 2026-12-27/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /資料.*順番を決める/ }));
  expect(screen.getByText(/この依頼は取り消されます/)).toBeTruthy();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("一覧を開いたまま新しい依頼を確認でき、更新だけでは返答しない", async () => {
  const repo = show("b", { ...data, requests: new Map() });
  await screen.findByRole("button", { name: "配分を提案" });
  repo.load.mockResolvedValueOnce(data);
  fireEvent.click(button("依頼を更新"));
  await screen.findByRole("region", requests);
  expect(screen.queryByRole("button", { name: "配分を提案" })).toBeNull();
  expect(repo.resolveRequest).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it.each([
  { view: "別ウインドウ", actor: "b", assigned: ["b"] },
  { view: "別ウインドウ", actor: "a", assigned: [] },
  { view: "別タブ", actor: "a", assigned: ["b"] },
  { view: "別タブ", actor: "b", assigned: [] },
])("$view の Slack で返答後、$actor が戻ると返答待ちを外し、新しい担当だけを映す", async ({ view, actor, assigned }) => {
  const repo = show(actor);
  const section = within(await screen.findByRole("region", requests));
  expect(section.getByText(/Slack での返答/)).toBeTruthy();
  fireEvent.click(button(actor === "a" ? "相手の返答待ち 1" : "自分の返答待ち 1"));
  fireEvent(window, new Event("blur"));
  repo.load.mockResolvedValue({ ...data, tasks: [{ ...task, assigneeIds: assigned }], requests: new Map() });
  if (view === "別タブ") fireEvent(document, new Event("visibilitychange"));
  fireEvent(window, new Event("focus"));
  if (assigned.length) await screen.findByRole("img", { name: /メンバーB/ });
  else await screen.findByRole("button", { name: "配分を提案" });
  expect(screen.queryByRole("region", requests)).toBeNull();
  expect(screen.queryByText(/返答待ち/)).toBeNull();
  expect(screen.queryByText(/見送りました|引き受けました/)).toBeNull();
  expect(repo.load).toHaveBeenCalledTimes(2);
  expect(repo.resolveRequest).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("返答中にチームを切り替えたら前の依頼の結果を持ち込まない", async () => {
  const repo = show();
  let finish: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  repo.resolveRequest.mockReturnValueOnce(saving);
  await screen.findByRole("region", requests);
  fireEvent.click(button("引き受ける"));
  repo.load.mockResolvedValueOnce({ ...data, tasks: [{ ...task, groupId: "other", title: "次の準備" }], requests: new Map() });
  repo.rerender(<TasksPage groupId="other" userId="b" repository={repo} />);
  await screen.findByText("次の準備");
  await act(async () => { finish(); await saving; });
  expect(repo.load.mock.calls).toEqual([["g"], ["other"]]);
  expect(screen.queryByText("引き受けました。")).toBeNull();
  expect(screen.getByText("次の準備")).toBeTruthy();
});

it("未配備なら依頼は閲覧だけにし、通常の詳細・追加・担当編集を残す", async () => {
  const repo = show("b", { ...data, requests: undefined });
  await screen.findByText(/依頼の状況を確認できません/);
  fireEvent.click(button("配分を提案"));
  await screen.findByText(/今は依頼を利用できません/);
  expect(screen.queryByRole("button", { name: "選んだ人に依頼" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "「順番を決める」の担当" }).matches(":disabled")).toBe(true);
  fireEvent.click(button("閉じる"));
  fireEvent.click(await screen.findByRole("button", { name: /順番を決める/ }));
  expect(screen.getByRole("checkbox", { name: "メンバーA" }).matches(":disabled")).toBe(false);
  fireEvent.click(button("閉じる"));
  fireEvent.click(button("タスクを追加"));
  expect(screen.getByRole("textbox", { name: "題名" })).toBeTruthy();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});
