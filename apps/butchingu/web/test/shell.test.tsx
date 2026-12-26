import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TeamShell } from "../src/TeamShell";
import type { ListTeams } from "../src/teams/teams";

const teams = [{ id: "a", name: "チームA", join_approval: "none" as const }, { id: "b", name: "チームB", join_approval: "required" as const }];
function openShell(path: string, listTeams: ListTeams = () => Promise.resolve(teams)) {
  const onSignOut = vi.fn(() => Promise.resolve());
  render(<MemoryRouter initialEntries={[path]}>
    <TeamShell userId="a" listTeams={listTeams} email="member@example.invalid" onSignOut={onSignOut} />
  </MemoryRouter>);
  return onSignOut;
}
afterEach(cleanup);

it("所属チームの枠と5つのナビを表示し、各画面へ移動できる", async () => {
  openShell("/");
  await screen.findByRole("heading", { name: "タスク" });
  const links = within(screen.getByRole("navigation")).getAllByRole("link");
  expect(links.map(link => link.textContent)).toEqual(["状態", "タスク", "会議", "メンバー", "コネクタ"]);
  const titles = ["コンディション", "タスク", "会議", "メンバー", "コネクタ"];
  for (const [index, link] of links.entries()) {
    expect(link.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    fireEvent.click(link);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(titles[index]);
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByRole("link", { current: "page" })).toEqual([link]);
    if (titles[index] === "タスク") expect(screen.getByRole("status").textContent).toContain("読み込み");
    else if (titles[index] === "コネクタ") expect(screen.getByRole("region", { name: "Slack" })).toBeTruthy();
    else expect(screen.queryByText("準備中")).toBeNull();
  }
});

it("旧無理ぽのリンクは同じチームの会議へ移す", async () => {
  openShell("/t/b/muripo");
  await screen.findByRole("heading", { name: "会議" });
  expect(screen.getByRole("link", { name: "会議", current: "page" }).getAttribute("href")).toBe("/t/b/meetings");
});

it("チームを開くと、そのチームのタスク画面になる", async () => {
  openShell("/t/b");
  await screen.findByRole("heading", { name: "タスク" });
  const tasks = screen.getByRole("link", { name: "タスク", current: "page" });
  expect(tasks.getAttribute("href")).toBe("/t/b/tasks");
});

it("状態の深いリンクから開くと、タスクへ移らずに状態の画面のままになる", async () => {
  openShell("/t/a/condition");
  await screen.findByRole("heading", { name: "コンディション" });
  const condition = screen.getByRole("link", { name: "状態", current: "page" });
  expect(condition.getAttribute("href")).toBe("/t/a/condition");
  expect(screen.getByRole("link", { name: "タスク" }).getAttribute("aria-current")).toBeNull();
});

it("深いリンクから開き、チームを替えても表示中のタスク画面を保つ", async () => {
  openShell("/t/a/tasks");
  await screen.findByRole("heading", { name: "タスク" });
  const trigger = screen.getByRole("button", { name: /チームを切り替え/ });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /チームB/ }));
  expect(trigger.textContent).toContain("チームB");
  const tasks = screen.getByRole("link", { name: "タスク" });
  expect(tasks.getAttribute("href")).toBe("/t/b/tasks");
  expect(tasks.getAttribute("aria-current")).toBe("page");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(screen.getByRole("menuitemradio", { name: /チームB/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: "チームを作成" }));
  expect(screen.getByRole("heading", { name: "チームを作成" })).toBeTruthy();
  expect(trigger.textContent).toContain("チームB");
});

it("自分のメニューから設定とログアウトを選べる", async () => {
  const onSignOut = openShell("/t/a/members");
  const account = await screen.findByRole("button", { name: /自分のメニュー/ });
  expect(account.textContent).toContain("member@example.invalid");
  fireEvent.click(account);
  fireEvent.click(screen.getByRole("menuitem", { name: "設定" }));
  expect(screen.getByRole("heading", { name: "設定" })).toBeTruthy();
  fireEvent.click(account);
  fireEvent.click(screen.getByRole("menuitem", { name: "ログアウト" }));
  expect(onSignOut).toHaveBeenCalledOnce();
});

it("チームが0件でも作成への導線と設定にアクセスできる", async () => {
  openShell("/t/missing/tasks", () => Promise.resolve([]));
  const create = await screen.findByRole("link", { name: "チームを作成" });
  const nav = screen.getByRole("navigation");
  expect(nav.querySelectorAll('[aria-disabled="true"]')).toHaveLength(5);
  expect(within(nav).queryAllByRole("link")).toHaveLength(0);
  fireEvent.click(create);
  expect(screen.getByRole("heading", { name: "チームを作成" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /自分のメニュー/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "設定" }));
  expect(screen.getByRole("heading", { name: "設定" })).toBeTruthy();
});

it("チーム一覧の失敗から再試行し、所属外のURLを既定のチームへ戻す", async () => {
  const listTeams = vi.fn<ListTeams>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(teams);
  openShell("/t/missing/connectors", listTeams);
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  await screen.findByRole("heading", { name: "タスク" });
  expect(screen.getByRole("link", { name: "タスク" }).getAttribute("href")).toBe("/t/a/tasks");
  expect(listTeams).toHaveBeenCalledTimes(2);
});
