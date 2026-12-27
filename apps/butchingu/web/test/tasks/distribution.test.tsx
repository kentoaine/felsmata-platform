import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, assert, beforeAll, expect, it, vi } from "vitest";
import * as api from "../../src/api";
import { TasksPage } from "../../src/tasks/TasksPage";
import { taskRepository, type Task, type TaskData, type TaskRepository } from "../../src/tasks/tasks";
import { installTestDialog } from "../dialog";

beforeAll(installTestDialog);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const task: Task = { id: "one", title: "会場を決める", groupId: "g", kind: "team", typeId: "k",
  createdBy: "a", status: "todo", assigneeIds: [] };
const two: Task = { ...task, id: "two", title: "資料を書く", status: "doing" };
const three: Task = { ...task, id: "three", title: "日程を決める" };
const offer = { name: "配分を提案" };
const confirm = { name: "選んだ人に依頼" };
const sent = (taskId: string, userId: string) => ["g", { taskId, userId, requestedBy: "b" }];

function show(tasks = [task, two, three], readOnly = false, userId = "b") {
  const data: TaskData = { tasks, types: [], taskLinks: new Map(), requests: new Map(), members: [
    { id: "a", name: "メンバーA", role: "owner" }, { id: "b", name: "メンバーB", role: "member" },
  ] };
  const repository = {
    ...taskRepository,
    load: vi.fn<TaskRepository["load"]>().mockResolvedValue(data),
    suggestDistribution: vi.fn<TaskRepository["suggestDistribution"]>().mockResolvedValue({ suggestions: [
      { taskId: "two", userId: "a" }, { taskId: "one", userId: "b" }, { taskId: "three", userId: "a" },
    ] }),
    requestTask: vi.fn<TaskRepository["requestTask"]>().mockResolvedValue(undefined),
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
  expect(dialog.getByText(/設定済みの投稿先にも依頼先とタスク名・期限を通知します/)).toBeTruthy();
  expect(repo.suggestDistribution.mock.calls).toEqual([["g"]]);
  expect(dialog.getAllByRole("combobox").map(row => row.getAttribute("aria-label"))).toEqual(["「資料を書く」の担当", "「会場を決める」の担当"]);
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "a" } });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("一般メンバーが候補の変更と解除を確認したときだけ、残した行を順に依頼する", async () => {
  const repo = show();
  const dialog = await open();
  const first = dialog.getByLabelText<HTMLSelectElement>("「資料を書く」の担当");
  expect(first.value).toBe("a");
  fireEvent.change(first, { target: { value: "b" } });
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "" } });
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", confirm));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.requestTask.mock.calls).toMatchObject([sent("two", "b"), sent("three", "a")]);
  const ids = repo.requestTask.mock.calls.map(([, request]) => request.id);
  expect(new Set(ids).size).toBe(2);
  for (const id of ids) expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(repo.load).toHaveBeenCalledTimes(3);
  expect(repo.assign).not.toHaveBeenCalled();
  expect(await screen.findByText(/2件を依頼しました/)).toBeTruthy();
});

it("今週の不足と提案理由を表示し、候補を変えた行や未知の理由を含む行では理由を出さない", async () => {
  const request = vi.spyOn(api, "apiRequest").mockResolvedValueOnce(Response.json({
    suggestions: [
      { task_id: "one", user_id: "a", reason: "fewest_tasks", reasons: ["light_week", "few_due_in_week", "fewest_tasks"] },
      { task_id: "two", user_id: "b", reason: "fewest_tasks", reasons: ["unknown", "light_week"] },
      { task_id: "three", user_id: null, reason: "no_candidate" },
    ],
    shortfall: { count: 1, actions: ["reduce_scope", "discuss_deadline"] },
  }));
  const repo = show();
  repo.suggestDistribution.mockImplementationOnce(groupId => taskRepository.suggestDistribution(groupId));
  const dialog = await open();
  expect(request.mock.calls).toEqual([["/v1/groups/g/tasks/distribution?details=1"]]);
  expect(dialog.getByText("今週は受け手が1件分足りません。範囲を絞るか、期限の相談を。")).toBeTruthy();
  const reason = "今週の負荷が軽い・同じ週の期限が少ない・未完了の担当が少ない";
  const select = dialog.getByRole("combobox", { name: "「会場を決める」の担当", description: `期限なし ${reason}` });
  expect(dialog.getAllByRole("combobox", { description: "期限なし" })).toHaveLength(2);
  fireEvent.change(select, { target: { value: "b" } });
  expect(dialog.queryByText(/今週の負荷|unknown/)).toBeNull();
  fireEvent.change(select, { target: { value: "a" } });
  expect(dialog.getByText(reason)).toBeTruthy();
  expect(repo.requestTask).not.toHaveBeenCalled();
});

it("公平さと経験の理由を短く示し、選び直すときも同じ種類を終えた人が分かる", async () => {
  const repo = show([task, two]);
  repo.suggestDistribution.mockResolvedValue({ suggestions: [
    { taskId: "one", userId: "b", reasons: ["fewer_recent_requests", "done_same_type"], experiencedUserIds: ["b"] },
    { taskId: "two", userId: null },
  ] });
  const dialog = await open();
  expect(dialog.getByText("最近の引き受けが少ない・同じ種類の経験あり")).toBeTruthy();
  const names = (title: string) => within(dialog.getByLabelText(`「${title}」の担当`)).getAllByRole("option").map(option => option.textContent);
  expect(names("会場を決める")).toEqual(["依頼しない", "メンバーA", "メンバーB（あなた）・経験あり"]);
  expect(names("資料を書く")).toEqual(["依頼しない", "メンバーA", "メンバーB（あなた）"]);
});

it.each([
  { action: "reduce_scope", hint: "範囲を絞れないか相談を。" },
  { action: "discuss_deadline", hint: "期限の相談を。" },
] as const)("候補がいないときも API から届いた対策だけを提案する（$action）", async ({ action, hint }) => {
  const repo = show([task]);
  repo.suggestDistribution.mockResolvedValue({ suggestions: [{ taskId: "one", userId: null }], shortfall: { count: 1, actions: [action] } });
  const dialog = await open();
  expect(dialog.getByText("今週は受け手が1件分足りません。" + hint)).toBeTruthy();
  expect(dialog.getByRole<HTMLButtonElement>("button", confirm).disabled).toBe(true);
});

it("自分への提案をまとめて外しても別の人に振り替えず、残した行だけを依頼する", async () => {
  const repo = show();
  repo.suggestDistribution.mockResolvedValue({ suggestions: [
    { taskId: "two", userId: "b", reasons: ["light_week"] }, { taskId: "one", userId: "b" }, { taskId: "three", userId: "a" },
  ] });
  expect(await screen.findByText("チーム全体の未割当 3件")).toBeTruthy();
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", { name: "今回の提案から自分を外す" }));
  expect(dialog.queryByText("今週の負荷が軽い")).toBeNull();
  expect(dialog.getAllByRole<HTMLSelectElement>("combobox").map(select => select.value)).toEqual(["", "", "a"]);
  expect(dialog.getByRole("status").textContent).toBe("1 / 3 件を選択");
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", confirm));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.requestTask.mock.calls).toMatchObject([sent("three", "a")]);
});

it("候補なしや退会済みの行では理由を出さず、全件を未割当のまま閉じられる", async () => {
  const repo = show([task, two]);
  repo.suggestDistribution.mockResolvedValue({ suggestions: [
    { taskId: "one", userId: null }, { taskId: "two", userId: "former", reasons: ["light_week"] },
  ] });
  const dialog = await open();
  expect(dialog.getByText(/未割当のまま閉じられます/)).toBeTruthy();
  expect(dialog.getAllByRole<HTMLSelectElement>("combobox").map(select => select.value)).toEqual(["", ""]);
  expect(dialog.getByRole<HTMLButtonElement>("button", confirm).disabled).toBe(true);
  expect(screen.getByRole("dialog").textContent).not.toMatch(/未共有|体調|段階|low|former|今週の負荷/);
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("候補がない行は担当なしで始まり、選んだ人を外すと依頼できない", async () => {
  const repo = show([task]);
  repo.suggestDistribution.mockResolvedValue({ suggestions: [{ taskId: "one", userId: null }] });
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
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("途中で失敗したら依頼済みの行を固定し、残りだけを変更して再試行できる", async () => {
  const repo = show();
  repo.requestTask.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toContain("1件を依頼");
  expect(dialog.getByText("メンバーA・依頼済み")).toBeTruthy();
  expect(dialog.queryByLabelText("「資料を書く」の担当")).toBeNull();
  expect(repo.requestTask).toHaveBeenCalledTimes(2);
  fireEvent.change(dialog.getByLabelText("「会場を決める」の担当"), { target: { value: "a" } });
  fireEvent.click(dialog.getByRole("button", { name: "残りを依頼" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.requestTask.mock.calls).toMatchObject([
    sent("two", "a"), sent("one", "b"), sent("one", "a"), sent("three", "a"),
  ]);
});

it("読み込みの再試行で対象がなくなったら依頼を出さない", async () => {
  const repo = show();
  repo.suggestDistribution.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ suggestions: [] });
  fireEvent.click(await screen.findByRole("button", offer));
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  await screen.findByText("配分できるタスクはありません。");
  expect(screen.queryByRole("button", confirm)).toBeNull();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("配分を閲覧できなければ候補なしと区別し、依頼へ進めない", async () => {
  const repo = show();
  repo.suggestDistribution.mockRejectedValueOnce(new api.ApiRequestError("GET", 403));
  fireEvent.click(await screen.findByRole("button", offer));
  expect((await screen.findByRole("alert")).textContent).toContain("参加権限");
  expect(screen.queryByRole("button", confirm)).toBeNull();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("確認中に他の担当が付いた行、完了した行、候補が脱退した行に追加しない", async () => {
  const repo = show();
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, members: repo.data.members.filter(person => person.id === "b"),
    tasks: [{ ...task, assigneeIds: ["a"] }, { ...two, status: "done" }, three] });
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByText("タスクやメンバーが変わった行は外しました。");
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
  expect(dialog.queryByRole("combobox")).toBeNull();
});

it("通信が途切れても同じ依頼が保存済みなら再送しない", async () => {
  const repo = show([task, two]);
  const dialog = await open();
  repo.requestTask.mockRejectedValueOnce(new Error());
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByRole("alert");
  const submitted = repo.requestTask.mock.calls[0]?.[1];
  assert.isDefined(submitted);
  repo.load.mockResolvedValueOnce({ ...repo.data, requests: new Map([[two.id, submitted]]) });
  fireEvent.click(dialog.getByRole("button", { name: "残りを依頼" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(repo.requestTask.mock.calls).toMatchObject([sent("two", "a"), sent("one", "b")]);
});

it("送信結果が不明なら同じ依頼 ID を使い、相手を変えたときだけ発行し直す", async () => {
  const repo = show([task]);
  repo.requestTask.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByRole("alert");
  fireEvent.click(dialog.getByRole("button", { name: "残りを依頼" }));
  await dialog.findByRole("alert");
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: "a" } });
  fireEvent.click(dialog.getByRole("button", { name: "残りを依頼" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const ids = repo.requestTask.mock.calls.map(([, request]) => request.id);
  expect(ids).toHaveLength(3);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[1]).not.toBe(ids[2]);
  expect(repo.assign).not.toHaveBeenCalled();
});

it("同じ候補でも他の依頼や先に決まった担当を自分の依頼成功に数えない", async () => {
  const repo = show([task, two]);
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, tasks: [{ ...task, assigneeIds: ["b"] }, two],
    requests: new Map([[two.id, { id: "new", taskId: two.id, requestedBy: "b", userId: "a" }]]) });
  fireEvent.click(dialog.getByRole("button", confirm));
  expect(await dialog.findAllByText("変更あり・対象外")).toHaveLength(2);
  expect(dialog.queryByText(/依頼済み/)).toBeNull();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("提案後に依頼を確認できなくなったら送信せず、直接の割り当てもしない", async () => {
  const repo = show([task]);
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, requests: undefined });
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toContain("今は依頼を利用できません");
  expect(dialog.queryByRole("button", confirm)).toBeNull();
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
});

it("依頼時に競合した行は対象から外し、他の行を重ねて送らない", async () => {
  const repo = show([task, two]);
  repo.requestTask.mockRejectedValueOnce(new api.ApiRequestError("POST", 409));
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  await dialog.findByText("変更あり・対象外");
  await dialog.findByText("メンバーB（あなた）・依頼済み");
  expect(dialog.queryByText(/未割当のまま閉じられます/)).toBeNull();
  expect(dialog.getByRole<HTMLButtonElement>("button", confirm).disabled).toBe(true);
  expect(repo.requestTask.mock.calls).toMatchObject([sent("two", "a"), sent("one", "b")]);
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  expect((await screen.findByRole("alert")).textContent).toBe("1件を依頼しました。1件の依頼は確認できませんでした。");
});

it("依頼中に権限を失ったら以後を送らず、依頼済みの件数と権限の確認を伝える", async () => {
  const repo = show();
  repo.requestTask.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new api.ApiRequestError("POST", 403));
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toMatch(/1件を依頼.*参加権限/);
  expect(dialog.queryByRole("button", { name: "残りを依頼" })).toBeNull();
  expect(repo.requestTask).toHaveBeenCalledTimes(2);
});

it("依頼前に所属を確認できなければ送らず、閉じるとタスクを読み直す", async () => {
  const repo = show();
  const dialog = await open();
  repo.load.mockResolvedValueOnce({ ...repo.data, members: [] });
  fireEvent.click(dialog.getByRole("button", confirm));
  expect((await dialog.findByRole("alert")).textContent).toContain("依頼を確認できません");
  expect(repo.requestTask).not.toHaveBeenCalled();
  expect(repo.assign).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  await screen.findByRole("button", offer);
  expect(repo.load).toHaveBeenCalledTimes(3);
});

it("1件目の依頼中は二重送信せず、画面を離れたら次の行を送らない", async () => {
  const repo = show();
  let finish: () => void;
  const sending = new Promise<void>(resolve => { finish = resolve; });
  repo.requestTask.mockReturnValueOnce(sending);
  const dialog = await open();
  fireEvent.click(dialog.getByRole("button", confirm));
  await waitFor(() => expect(repo.requestTask).toHaveBeenCalledTimes(1));
  expect(dialog.getByRole("button", { name: "依頼中" }).matches(":disabled")).toBe(true);
  repo.unmount();
  await act(async () => { finish(); await sending; });
  expect(repo.requestTask).toHaveBeenCalledTimes(1);
});
