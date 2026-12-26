import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ConditionRepository, MemberCondition } from "../../src/conditions/conditions";
import { MemberDetailPage } from "../../src/teams/MemberDetailPage";
import type { Task, TaskRepository } from "../../src/tasks/tasks";

afterEach(cleanup);
const team = { id: "g", name: "研究会", join_approval: "none" as const };
const task = (id: string, title: string, assigneeIds: string[], kind: Task["kind"] = "team"): Task => ({
  id, groupId: "g", kind, title, typeId: "t", status: "doing", dueAt: "2026-12-18", createdBy: "a", assigneeIds,
});
const tasks = {
  load: vi.fn<TaskRepository["load"]>(() => Promise.resolve({
    taskLinks: new Map(), types: [], tasks: [task("1", "発表資料", ["b"]), task("2", "別の人の分", ["a"]), task("3", "個人の分", ["b"], "personal")],
    members: [{ id: "a", name: "メンバー a", role: "owner" as const }, { id: "b", name: "メンバー b", role: "member" as const }],
  })),
} as unknown as TaskRepository;
const conditions = (rows: MemberCondition[]): ConditionRepository => ({ load: () => Promise.resolve(rows) });
const shared: MemberCondition = {
  id: "b", name: "メンバー b", state: "shared", level: "low", axes: { sleep: "low", schedule: "mid" }, updatedAt: "2026-12-11T01:00:00Z",
};
const open = (memberId: string, rows: MemberCondition[], extra = {}) => render(<MemoryRouter>
  <MemberDetailPage team={team} userId="a" memberId={memberId} tasks={tasks} conditions={conditions(rows)} {...extra} /></MemoryRouter>);

it("他のメンバーには共有された段階と担当のチームタスクだけを出し、点数と個人タスクの追加は出さない", async () => {
  open("b", [shared]);
  expect(await screen.findByText("余裕は少なめ")).toBeTruthy();
  expect(screen.getByText("睡眠 短め")).toBeTruthy();
  expect(screen.getByText("発表資料")).toBeTruthy();
  expect(screen.queryByText("別の人の分")).toBeNull();
  expect(screen.queryByText("個人の分")).toBeNull();
  expect(screen.queryByText(/点/)).toBeNull();
  expect(screen.queryByRole("form", { name: "個人タスクを追加" })).toBeNull();
  expect(screen.getByRole("link", { name: "メンバーに戻る" }).getAttribute("href")).toBe("/t/g/members");
});

it("共有していないメンバーは非公開と出す", async () => {
  open("b", [{ id: "b", name: "メンバー b", state: "hidden" }]);
  expect(await screen.findByText("このメンバーは共有していません。")).toBeTruthy();
});

it("自分には段階と点数、自分のタスクと追加の入力を出す", async () => {
  open("a", [], {
    loadMyCondition: () => Promise.resolve({ day: "2026-12-11", level: "good", score: 88, updatedAt: "2026-12-11T01:00:00Z" }),
    myTasks: () => Promise.resolve([{ id: "m", title: "レポート", dueAt: null }]),
    taskAdd: { loadKinds: () => Promise.resolve([]) },
  });
  expect((await screen.findByText(/88点/)).textContent).toContain("余裕あり");
  expect(await screen.findByText("レポート")).toBeTruthy();
  expect(screen.getByText("別の人の分")).toBeTruthy();
  expect(screen.getByRole("form", { name: "個人タスクを追加" })).toBeTruthy();
});

it("チームにいない人の詳細は開かない", async () => {
  open("zzz", []);
  expect((await screen.findByRole("alert")).textContent).toContain("いません");
});

it("自分の詳細は conditions の失敗に巻き込まれず、注記は共有設定への案内になる", async () => {
  const load = vi.fn<ConditionRepository["load"]>(() => Promise.reject(new Error()));
  open("a", [], {
    conditions: { load },
    loadMyCondition: () => Promise.resolve({ day: "2026-12-11", level: "good", score: 88, updatedAt: "2026-12-11T01:00:00Z" }),
    myTasks: () => Promise.resolve([]),
    taskAdd: { loadKinds: () => Promise.resolve([]) },
  });
  expect(await screen.findByText(/88点/)).toBeTruthy();
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByText(/本人が選んだ共有範囲/)).toBeNull();
  expect(screen.getByRole("link", { name: "共有設定" }).getAttribute("href")).toBe("/t/g/settings#share");
});

it("他人の conditions が失敗しても、今日の節だけに伝えて担当タスクは出す", async () => {
  open("b", [], { conditions: { load: () => Promise.reject(new Error()) } });
  expect((await screen.findByRole("alert")).textContent).toContain("今日の目安を読み込めませんでした");
  expect(screen.getByText("発表資料")).toBeTruthy();
});

it("前面に戻ったときに他人の段階を読み直す", async () => {
  const load = vi.fn<ConditionRepository["load"]>(() => Promise.resolve([shared]));
  open("b", [], { conditions: { load } });
  await screen.findByText("余裕は少なめ");
  expect(load).toHaveBeenCalledTimes(1);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});
