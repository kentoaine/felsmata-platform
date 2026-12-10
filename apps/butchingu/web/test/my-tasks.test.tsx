import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { apiRequest } from "../src/api";
import { listMyTasks, type ListMyTasks } from "../src/myTasks";
import { TasksPage } from "../src/TasksPage";
import type { TaskRepository } from "../src/tasks";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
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

function openPersonal(myTasks: ListMyTasks) {
  const repository = {
    load: vi.fn<TaskRepository["load"]>(() => Promise.resolve({ tasks: [], types: [], members: [{ id: "a", name: "メンバーA", role: "owner" }] })),
    create: vi.fn(), update: vi.fn(), assign: vi.fn(), plan: vi.fn(),
  } satisfies TaskRepository;
  render(<TasksPage groupId="g" userId="a" repository={repository} myTasks={myTasks} />);
  return repository;
}

it("個人の表示にだけ、本人だけに見える読むだけの区画を出す", async () => {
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
  expect(section.getByText("あなただけに見えます")).toBeTruthy();
  expect(section.getByLabelText("期限 2026-12-12").textContent).toBe("12/12");
  expect(section.getAllByText("未完了")).toHaveLength(2);
  expect(section.queryAllByRole("button")).toHaveLength(0);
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
