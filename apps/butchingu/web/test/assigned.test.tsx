import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { listAssignedTasks, type AssignedTask, type ListAssignedTasks } from "../src/assignedTasks";
import { AssignedTasksPage } from "../src/AssignedTasksPage";
import { meetingDate } from "../src/meetings";

vi.mock("../src/api", { spy: true });
afterEach(() => {
  cleanup();
  vi.mocked(apiRequest).mockReset();
});
const day = (offset: number) => meetingDate(Date.now() + offset * 86_400_000);
const task = (id: string, dueAt: string | null, status: AssignedTask["status"] = "todo"): AssignedTask =>
  ({ id, groupId: "g1", groupName: "企画チーム", title: `仕事${id}`, status, dueAt });
const open = (load: ListAssignedTasks) => render(<MemoryRouter><AssignedTasksPage load={load} /></MemoryRouter>);

it("チームをまたいだ担当を受け取り、届いた順（期日の近い順）に並べて件数を期限ごとに数える", async () => {
  open(() => Promise.resolve([task("1", day(-1)), task("2", day(0), "doing"), task("3", day(3)), task("4", null)]));
  await screen.findByText("仕事1");
  const counts = within(screen.getByRole("list", { name: "期限ごとの件数" })).getAllByRole("listitem").map(item => item.textContent);
  expect(counts).toEqual(["2今日まで", "17日以内", "1期限なし・その先"]);
  const links = screen.getAllByRole("link");
  expect(links.map(link => link.textContent)).toEqual([
    expect.stringMatching(/^期限切れ.*仕事1企画チーム未着手$/), "今日仕事2企画チーム実行中",
    expect.stringMatching(/^\d\d\/\d\d仕事3/), "期限なし仕事4企画チーム未着手",
  ]);
  expect(links[0]?.getAttribute("href")).toBe("/t/g1/tasks");
});

it("読み込みに失敗したら再試行でき、担当が無ければそう伝える", async () => {
  const load = vi.fn<ListAssignedTasks>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  open(load);
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  expect(await screen.findByText("担当のタスクはありません。")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});

it("API の応答をそのまま型に合わせ、完了済みや余分な状態を受け付けない", async () => {
  const row = { id: "t", group_id: "g", group_name: "読書会", title: "本を選ぶ", status: "doing", due_at: "2026-12-24", fm_task_id: null };
  vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({ tasks: [row] }));
  expect(await listAssignedTasks()).toEqual([{ id: "t", groupId: "g", groupName: "読書会", title: "本を選ぶ", status: "doing", dueAt: "2026-12-24" }]);
  expect(apiRequest).toHaveBeenCalledWith("/v1/groups/my-tasks");
  vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({ tasks: [{ ...row, status: "done" }] }));
  await expect(listAssignedTasks()).rejects.toThrow();
});
