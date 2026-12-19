import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { ApiError, ApiRequestError, apiRequest } from "../src/api";
import { listMyTasks, type ListMyTasks } from "../src/myTasks";
import { TasksPage } from "../src/TasksPage";
import { taskRepository, type TaskRepository } from "../src/tasks";
import { installTestDialog } from "./dialog";

vi.mock("../src/api", { spy: true });
vi.mock("../src/auth", () => ({
  apiBase: "https://api.example.invalid",
  auth: { getSession: () => Promise.resolve({ data: { session: { access_token: "" } }, error: null }) },
}));
const request = vi.mocked(apiRequest);
beforeAll(installTestDialog);
afterEach(() => {
  request.mockReset();
  cleanup();
});

const row = { id: "t1", title: "レポートを書く", due_at: "2026-12-12T12:00:00+00:00", status: "open", goal: "3枚", load: "normal",
  fm_task_steps: [{ id: "s", task_id: "t1", title: "見出しを決める", minutes: 25, position: 0, done_at: null }] };

it("本人の GET /v1/tasks から未完了だけを題名と期限にして返す", async () => {
  request.mockResolvedValueOnce(Response.json({ categories: [], tasks: [row,
    { ...row, id: "t2", title: "候補", status: "inbox" },
    { ...row, id: "t3", title: "済んだこと", status: "done" },
    { ...row, id: "t4", title: "期限なし", due_at: null }] }));
  expect(await listMyTasks()).toEqual([
    { id: "t1", title: "レポートを書く", dueAt: "2026-12-12T12:00:00+00:00" },
    { id: "t4", title: "期限なし", dueAt: null },
  ]);
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/v1/tasks"]);
});

it("知らない状態のタスクが混ざっても、区画全体は失敗せず未完了だけを返す", async () => {
  request.mockResolvedValueOnce(Response.json({ tasks: [row, { ...row, id: "t5", title: "保留", status: "paused" }] }));
  expect(await listMyTasks()).toEqual([{ id: "t1", title: "レポートを書く", dueAt: "2026-12-12T12:00:00+00:00" }]);
  request.mockResolvedValueOnce(Response.json({ tasks: [{ ...row, status: 1 }] }));
  await expect(listMyTasks()).rejects.toThrow();
});

function openPersonal(myTasks: ListMyTasks, readOnly = false, taskLinks = new Map<string, string>()) {
  const repository = {
    ...taskRepository,
    load: vi.fn<TaskRepository["load"]>(() => Promise.resolve({ taskLinks, tasks: [], types: [], members: [{ id: "a", name: "メンバーA", role: "owner" }] })),
    plan: vi.fn<TaskRepository["plan"]>(),
  } satisfies TaskRepository;
  render(<TasksPage groupId="g" userId="a" readOnly={readOnly} repository={repository} myTasks={myTasks} />);
  return repository;
}

it("個人の表示にだけ、未完了のタスクとグループに出す操作を表示する", async () => {
  const outerTz = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  onTestFinished(() => {
    if (outerTz === undefined) delete process.env.TZ;
    else process.env.TZ = outerTz;
  });
  const tokyoDec12MorningUtcDec11 = "2026-12-11T20:00:00+00:00";
  const myTasks = vi.fn<ListMyTasks>(() => Promise.resolve([
    { id: "t1", title: "レポートを書く", dueAt: tokyoDec12MorningUtcDec11 }, { id: "t4", title: "期限なし", dueAt: null }]));
  const repository = openPersonal(myTasks);
  await screen.findByRole("button", { name: "個人" });
  expect(screen.queryByRole("region", { name: "FELSMATA のタスク" })).toBeNull();
  expect(myTasks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "個人" }));
  const section = within(await screen.findByRole("region", { name: "FELSMATA のタスク" }));
  expect(await section.findByText("レポートを書く")).toBeTruthy();
  expect(section.getByText(/題名つきでチームに見えます/)).toBeTruthy();
  expect(section.getByLabelText("期限 2026-12-12").textContent).toBe("12/12");
  expect(section.getAllByText("未完了")).toHaveLength(2);
  expect(section.getAllByRole("button", { name: "グループに出す" })).toHaveLength(2);
  expect(repository.load.mock.calls).toEqual([["g"]]);
});

it("読み込めないときは区画の中で知らせ、再試行できる", async () => {
  const myTasks = vi.fn<ListMyTasks>().mockRejectedValueOnce(new Error("API リクエストに失敗しました (500)"))
    .mockResolvedValueOnce([]);
  openPersonal(myTasks);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const section = within(screen.getByRole("region", { name: "FELSMATA のタスク" }));
  expect((await section.findByRole("alert")).textContent).toContain("FELSMATA のタスクを読み込めませんでした。");
  fireEvent.click(section.getByRole("button", { name: "再試行" }));
  expect(await section.findByText("未完了のタスクはありません")).toBeTruthy();
  expect(myTasks).toHaveBeenCalledTimes(2);
});

const personalTasks: ListMyTasks = () => Promise.resolve([
  { id: row.id, title: row.title, dueAt: row.due_at }, { id: "t2", title: "資料を読む", dueAt: null },
]);
const sharedTask = { id: "mirror", group_id: "g", scope: "personal", title: row.title, type_id: "k", status: "todo",
  start_at: null, due_at: null, created_by: "a", assignments: [], linked_fm_task_id: row.id };

function respondWithGroup(tasks: (typeof sharedTask)[]) {
  request.mockResolvedValueOnce(Response.json({ tasks }))
    .mockResolvedValueOnce(Response.json({ types: [{ id: "k", name: "その他", color_token: "text-2" }] }))
    .mockResolvedValueOnce(Response.json({ members: [{ user_id: "a", role: "owner", status: "active" }] }));
}

it.each([
  { direction: "to_felsmata", shared: false },
  { direction: "to_group", shared: true },
  { direction: undefined, shared: true },
])("linked_direction=$direction の共有表示と期限・担当の編集権限", async ({ direction, shared }) => {
  const groupTask = { ...sharedTask, scope: "team", linked_direction: direction };
  respondWithGroup([groupTask]);
  render(<TasksPage groupId="g" userId="a" myTasks={personalTasks} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const personal = within(await screen.findByRole("listitem", { name: row.title }));
  expect(Boolean(personal.queryByText("グループに出しています"))).toBe(shared);
  expect(Boolean(personal.queryByRole("button", { name: "やめる" }))).toBe(shared);

  fireEvent.click(screen.getByRole("button", { name: "チーム" }));
  fireEvent.click(screen.getByRole("button", { name: /レポートを書く/ }));
  const editor = within(screen.getByRole("dialog"));
  expect(editor.getByLabelText("期限").matches(":disabled")).toBe(shared);
  expect(editor.getByRole("checkbox", { name: /あなた/ }).matches(":disabled")).toBe(shared);
});

it("1件を出し、やめるたびに一覧を読み直してボードと本人の行に反映する", async () => {
  respondWithGroup([]);
  render(<TasksPage groupId="g" userId="a" myTasks={personalTasks} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const section = within(screen.getByRole("region", { name: "FELSMATA のタスク" }));
  const first = within(await section.findByRole("listitem", { name: row.title }));
  const second = within(section.getByRole("listitem", { name: "資料を読む" }));
  request.mockResolvedValueOnce(Response.json({ group_task_id: sharedTask.id }, { status: 201 }));
  respondWithGroup([sharedTask]);
  const share = first.getByRole("button", { name: "グループに出す" });
  fireEvent.click(share);
  expect(share.matches(":disabled")).toBe(true);
  expect(await first.findByText("グループに出しています")).toBeTruthy();
  expect(screen.getByRole("button", { name: /レポートを書く/ })).toBeTruthy();
  expect(second.getByRole("button", { name: "グループに出す" })).toBeTruthy();
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  respondWithGroup([]);
  const unshare = first.getByRole("button", { name: "やめる" });
  fireEvent.click(unshare);
  expect(unshare.matches(":disabled")).toBe(true);
  expect(await first.findByRole("button", { name: "グループに出す" })).toBeTruthy();
  expect(first.queryByText("グループに出しています")).toBeNull();
  expect(screen.queryByRole("button", { name: /レポートを書く/ })).toBeNull();
  const groupReads = ["tasks", "task-types", "members"].map(path => [`/v1/groups/g/${path}`, "GET", undefined]);
  expect(request.mock.calls.map(([path, init]) => [path, init?.method ?? "GET", init?.body])).toEqual([
    ...groupReads, ["/v1/groups/g/task-links", "POST", JSON.stringify({ fm_task_id: row.id })], ...groupReads,
    ["/v1/groups/g/task-links/mirror", "DELETE", undefined], ...groupReads,
  ]);
});

it("共有リクエストの失敗を両方のエラー型で判定でき、元の応答を参照できる", async () => {
  const response = new Response(null, { status: 409 });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(response));
  const share = taskRepository.share("g", row.id);
  await expect(share).rejects.toBeInstanceOf(ApiError);
  await expect(share).rejects.toBeInstanceOf(ApiRequestError);
  await expect(share).rejects.toMatchObject({ method: "POST", status: 409, response });
});

it.each([
  ["POST", 409, "このタスクは別のグループに出しているため、ここには出せません。"],
  ["POST", 500, "共有状況を更新できませんでした。もう一度お試しください。"],
  ["DELETE", 409, "共有状況を更新できませんでした。もう一度お試しください。"],
  ["GET", 409, "共有状況を更新できませんでした。もう一度お試しください。"],
] as const)("%s が %i なら、その操作に応じた理由を行に表示する", async (method, status, message) => {
  respondWithGroup(method === "DELETE" ? [sharedTask] : []);
  render(<TasksPage groupId="g" userId="a" myTasks={personalTasks} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const first = within(await screen.findByRole("listitem", { name: row.title }));
  if (method === "GET") request.mockResolvedValueOnce(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status })));
  fireEvent.click(first.getByRole("button", { name: method === "DELETE" ? "やめる" : "グループに出す" }));
  expect((await first.findByRole("alert")).textContent).toBe(message);
});

it("操作に失敗した行で案内し、もう一度押せる", async () => {
  const repository = openPersonal(personalTasks);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const first = within(await screen.findByRole("listitem", { name: row.title }));
  const second = within(screen.getByRole("listitem", { name: "資料を読む" }));
  request.mockRejectedValueOnce(new Error("共有に失敗"));
  const share = first.getByRole("button", { name: "グループに出す" });
  fireEvent.click(share);
  expect((await first.findByRole("alert")).textContent).toContain("もう一度お試しください");
  expect(second.queryByRole("alert")).toBeNull();
  expect(share.matches(":disabled")).toBe(false);
  expect(repository.load).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(Response.json({ group_task_id: "mirror" }, { status: 201 }));
  repository.load.mockResolvedValueOnce({ tasks: [], members: [{ id: "a", name: "メンバーA", role: "owner" }],
    types: [], taskLinks: new Map([[row.id, "mirror"]]) });
  fireEvent.click(share);
  expect(await first.findByRole("button", { name: "やめる" })).toBeTruthy();
  expect(first.queryByRole("alert")).toBeNull();
});

it("停止中は共有の印を残し、出す・やめるのどちらのボタンも表示しない", async () => {
  openPersonal(personalTasks, true, new Map([[row.id, "mirror"]]));
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const section = within(screen.getByRole("region", { name: "FELSMATA のタスク" }));
  expect(await section.findByText("グループに出しています")).toBeTruthy();
  expect(section.getAllByRole("listitem")).toHaveLength(2);
  expect(section.queryAllByRole("button")).toHaveLength(0);
});

it("出したタスクがこのグループの一覧に無ければ、共有済みと表示せず行に案内する", async () => {
  openPersonal(personalTasks);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  const first = within(await screen.findByRole("listitem", { name: row.title }));
  request.mockResolvedValueOnce(Response.json({ group_task_id: "another-mirror" }, { status: 201 }));
  fireEvent.click(first.getByRole("button", { name: "グループに出す" }));
  expect(await first.findByRole("alert")).toBeTruthy();
  expect(first.queryByText("グループに出しています")).toBeNull();
  expect(first.getByRole("button", { name: "グループに出す" }).matches(":disabled")).toBe(false);
});

const kinds = [{ kind: "slides", label: "スライド", unit: "枚", defaultQuantity: 20, maxQuantity: 200 },
  { kind: "report", label: "レポート", unit: "ページ", defaultQuantity: 5, maxQuantity: 50 }];
const estimated = { totalMinutes: 180, capped: false, phases: [{ key: "outline", name: "構成を決める", minutes: 30, skipped: false },
  { key: "extra", name: "省いた工程", minutes: 0, skipped: true }] };

it("個人タスクを類型と量つきで追加する。見込みは量に合わせて取り直し、締切は日本時間の23:59にする", async () => {
  const create = vi.fn<(task: unknown) => Promise<void>>(() => Promise.resolve());
  const estimate = vi.fn(() => Promise.resolve(estimated));
  const repository = { ...taskRepository, load: () => Promise.resolve({ taskLinks: new Map<string, string>(), tasks: [], types: [],
    members: [{ id: "a", name: "メンバーA", role: "owner" as const }] }) } satisfies TaskRepository;
  const myTasks = vi.fn<ListMyTasks>(() => Promise.resolve([]));
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={myTasks}
    taskAdd={{ create, estimate, loadKinds: () => Promise.resolve(kinds) }} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  fireEvent.click(await screen.findByRole("button", { name: "個人タスクを追加" }));
  const form = await screen.findByRole("form", { name: "個人タスクを追加" });
  fireEvent.change(within(form).getByLabelText("タイトル"), { target: { value: "ゼミ発表スライド" } });
  fireEvent.change(within(form).getByLabelText("期限"), { target: { value: "2026-12-18" } });
  await waitFor(() => expect(within(form).getByLabelText("類型").querySelectorAll("option")).toHaveLength(3));
  fireEvent.change(within(form).getByLabelText("類型"), { target: { value: "slides" } });
  expect(within(form).getByLabelText<HTMLInputElement>(/量/).value).toBe("20");
  expect((await within(form).findByRole("status", { name: "見込み" })).textContent).toContain("約3時間");
  expect(within(form).queryByText(/省いた工程/)).toBeNull();
  expect(estimate).toHaveBeenLastCalledWith("slides", 20);
  fireEvent.change(within(form).getByLabelText(/量/), { target: { value: "201" } });
  expect(within(form).getByRole("alert").textContent).toContain("200");
  expect(within(form).getByRole("button", { name: "追加" }).hasAttribute("disabled")).toBe(true);
  fireEvent.change(within(form).getByLabelText(/量/), { target: { value: "30" } });
  await waitFor(() => expect(estimate).toHaveBeenLastCalledWith("slides", 30));
  fireEvent.click(within(form).getByRole("button", { name: "追加" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ title: "ゼミ発表スライド", dueDate: "2026-12-18", kind: "slides", quantity: 30 }));
  await waitFor(() => expect(myTasks).toHaveBeenCalledTimes(2));
});

it("類型を決めないときは kind も quantity も送らない。作成の失敗は入力を残して伝える", async () => {
  const create = vi.fn<(task: unknown) => Promise<void>>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
  const repository = { ...taskRepository, load: () => Promise.resolve({ taskLinks: new Map<string, string>(), tasks: [], types: [],
    members: [{ id: "a", name: "メンバーA", role: "owner" as const }] }) } satisfies TaskRepository;
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={() => Promise.resolve([])}
    taskAdd={{ create, loadKinds: () => Promise.resolve(kinds) }} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  fireEvent.click(await screen.findByRole("button", { name: "個人タスクを追加" }));
  const form = await screen.findByRole("form", { name: "個人タスクを追加" });
  fireEvent.change(within(form).getByLabelText("タイトル"), { target: { value: "買い物" } });
  fireEvent.click(within(form).getByRole("button", { name: "追加" }));
  expect((await within(form).findByRole("alert")).textContent).toContain("追加できませんでした");
  expect(within(form).getByLabelText<HTMLInputElement>("タイトル").value).toBe("買い物");
  fireEvent.click(within(form).getByRole("button", { name: "追加" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create).toHaveBeenLastCalledWith({ title: "買い物", dueDate: "" });
});

it("量の表記だけが変わっても見込みは計算中のまま止まらない", async () => {
  const estimate = vi.fn(() => Promise.resolve({ totalMinutes: 180, capped: false, phases: [] }));
  const repository = { ...taskRepository, load: () => Promise.resolve({ taskLinks: new Map<string, string>(), tasks: [], types: [],
    members: [{ id: "a", name: "メンバーA", role: "owner" as const }] }) } satisfies TaskRepository;
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={() => Promise.resolve([])}
    taskAdd={{ create: vi.fn(), loadKinds: () => Promise.resolve(kinds), estimate }} />);
  fireEvent.click(await screen.findByRole("button", { name: "個人" }));
  fireEvent.click(await screen.findByRole("button", { name: "個人タスクを追加" }));
  const form = await screen.findByRole("form", { name: "個人タスクを追加" });
  fireEvent.change(within(form).getByLabelText("類型"), { target: { value: "slides" } });
  expect((await within(form).findByRole("status", { name: "見込み" })).textContent).toContain("約3時間");
  fireEvent.change(within(form).getByLabelText(/量/), { target: { value: "020" } });
  expect(within(form).getByRole("status", { name: "見込み" }).textContent).toContain("約3時間");
});

it("チームのタスクが無いときは、FELSMATA のタスクから選ぶ入口を出し、個人の表示ではそれを先頭に置く", async () => {
  const myTasks = vi.fn<ListMyTasks>(() => Promise.resolve([{ id: "t1", title: "レポートを書く", dueAt: null }]));
  openPersonal(myTasks);
  const empty = within(await screen.findByRole("region", { name: "チームのタスクはまだありません" }));
  expect(screen.queryByRole("group", { name: "種類" })).toBeNull();
  expect(screen.getAllByRole("button", { name: /タスクを追加/ })).toHaveLength(1);
  fireEvent.click(empty.getByRole("button", { name: "FELSMATA のタスクから選ぶ" }));
  expect(screen.getByRole("button", { name: "個人" }).getAttribute("aria-pressed")).toBe("true");
  const section = await screen.findByRole("region", { name: "FELSMATA のタスク" });
  await within(section).findByText("レポートを書く");
  const board = screen.getByRole("heading", { name: "未着手" });
  expect(section.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("region", { name: "チームのタスクはまだありません" })).toBeNull();
});

it("停止中のチームでは、空の案内に操作を出さない", async () => {
  openPersonal(() => Promise.resolve([]), true);
  const empty = within(await screen.findByRole("region", { name: "チームのタスクはまだありません" }));
  expect(empty.queryByRole("button")).toBeNull();
});
