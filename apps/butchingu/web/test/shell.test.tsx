import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TeamShell } from "../src/TeamShell";
import type { TeamSettingsRepository } from "../src/teamSettings";
import type { ListTeams } from "../src/teams";

const settings = vi.hoisted(() => ({
  load: () => Promise.resolve({ owner: true, types: [] }),
  rename: vi.fn(() => Promise.resolve()), leave: vi.fn(() => Promise.resolve()),
  addType: vi.fn(), renameType: vi.fn(), removeType: vi.fn(),
}));
vi.mock("../src/teamSettings", async original => ({
  ...await original<typeof import("../src/teamSettings")>(), teamSettingsRepository: settings satisfies TeamSettingsRepository,
}));

const teams = [{ id: "a", name: "チームA", join_approval: "none" as const }, { id: "b", name: "チームB", join_approval: "required" as const }];
function openShell(path: string, listTeams: ListTeams = () => Promise.resolve(teams)) {
  const onSignOut = vi.fn(() => Promise.resolve());
  const view = render(<MemoryRouter initialEntries={[path]}>
    <TeamShell userId="a" listTeams={listTeams} email="member@example.invalid" onSignOut={onSignOut} />
  </MemoryRouter>);
  return Object.assign(view, { onSignOut });
}
afterEach(cleanup);

const labels = ["今日", "状態", "タスク", "会議", "チーム設定", "メンバー", "コネクタ", "通知", "自分の担当", "共有範囲", "無理ぽAI", "設定"];

it("区分けしたナビを表示し、各画面へ移動すると見出しと上の帯の項目名が替わる", async () => {
  openShell("/");
  await screen.findByRole("heading", { level: 1, name: "今日" });
  const nav = screen.getByRole("navigation", { name: "メニュー" });
  expect(within(nav).getAllByRole("heading", { level: 2 }).map(heading => heading.textContent)).toEqual(["チーム", "人", "連携", "自分"]);
  const links = within(nav).getAllByRole("link");
  expect(links.map(link => link.textContent)).toEqual(labels);
  const titles = ["今日", "コンディション", "タスク", "会議", "チーム設定", "メンバー", "コネクタ", "通知", "自分の担当", "共有範囲", "無理ぽAI", "設定"];
  const topbar = document.querySelector(".topbar strong");
  for (const [index, link] of links.entries()) {
    expect(link.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    fireEvent.click(link);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(titles[index]);
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(topbar?.textContent).toBe(labels[index]);
    expect(screen.queryByText("準備中")).toBeNull();
  }
});

it("以前の設定の場所へのリンクは、それぞれの画面へ送る", async () => {
  const view = openShell("/t/b/settings#share");
  await screen.findByRole("heading", { level: 1, name: "共有範囲" });
  expect(screen.getByRole("link", { name: "共有範囲", current: "page" }).getAttribute("href")).toBe("/t/b/share");
  view.unmount();
  openShell("/settings#ai-consent");
  await screen.findByRole("heading", { level: 1, name: "無理ぽAI" });
  expect(screen.getByRole("link", { name: "無理ぽAI", current: "page" }).getAttribute("href")).toBe("/t/a/ai-consent");
});

it("狭い画面の引き出しは、Esc・背景・画面の移動で閉じ、フォーカスを戻す", async () => {
  openShell("/t/a/tasks");
  await screen.findByRole("heading", { level: 1, name: "タスク" });
  const toggle = screen.getByRole("button", { name: "メニューを開く" });
  expect(toggle.getAttribute("aria-controls")).toBe("app-sidebar");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /チームを切り替え/ }));
  expect(document.querySelector(".main")?.hasAttribute("inert")).toBe(true);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
  fireEvent.click(toggle);
  const scrim = document.querySelector(".scrim");
  if (!scrim) throw new Error("背景がありません");
  fireEvent.click(scrim);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("link", { name: "会議" }));
  await screen.findByRole("heading", { level: 1, name: "会議" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(document.querySelector(".main"));
});

it("旧無理ぽのリンクは同じチームの会議へ移す", async () => {
  openShell("/t/b/muripo");
  await screen.findByRole("heading", { name: "会議" });
  expect(screen.getByRole("link", { name: "会議", current: "page" }).getAttribute("href")).toBe("/t/b/meetings");
});

it("チームを開くと、そのチームの今日の画面になる", async () => {
  openShell("/t/b");
  await screen.findByRole("heading", { level: 1, name: "今日" });
  const today = screen.getByRole("link", { name: "今日", current: "page" });
  expect(today.getAttribute("href")).toBe("/t/b/today");
});

it("状態の深いリンクから開くと、今日へ移らずに状態の画面のままになる", async () => {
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
  const { onSignOut } = openShell("/t/a/members");
  const account = await screen.findByRole("button", { name: /自分のメニュー/ });
  expect(account.textContent).toContain("member@example.invalid");
  fireEvent.click(account);
  fireEvent.click(screen.getByRole("menuitem", { name: "設定" }));
  expect(screen.getByRole("heading", { level: 1, name: "設定" })).toBeTruthy();
  fireEvent.click(account);
  fireEvent.click(screen.getByRole("menuitem", { name: "ログアウト" }));
  expect(onSignOut).toHaveBeenCalledOnce();
});

it("チームが0件でも作成への導線と、チームに依らない画面にアクセスできる", async () => {
  openShell("/t/missing/tasks", () => Promise.resolve([]));
  const create = await screen.findByRole("link", { name: "チームを作成" });
  const nav = screen.getByRole("navigation");
  expect(nav.querySelectorAll('[aria-disabled="true"]')).toHaveLength(9);
  expect(within(nav).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/my-tasks", "/ai-consent", "/settings"]);
  fireEvent.click(create);
  expect(screen.getByRole("heading", { name: "チームを作成" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /自分のメニュー/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "設定" }));
  expect(screen.getByRole("heading", { level: 1, name: "設定" })).toBeTruthy();
  fireEvent.click(within(nav).getByRole("link", { name: "無理ぽAI" }));
  expect(screen.getByRole("heading", { level: 1, name: "無理ぽAI" })).toBeTruthy();
});

it("チーム一覧の失敗から再試行し、所属外のURLを既定のチームへ戻す", async () => {
  const listTeams = vi.fn<ListTeams>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(teams);
  openShell("/t/missing/connectors", listTeams);
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  await screen.findByRole("heading", { level: 1, name: "今日" });
  expect(screen.getByRole("link", { name: "今日", current: "page" }).getAttribute("href")).toBe("/t/a/today");
  expect(listTeams).toHaveBeenCalledTimes(2);
});

it("チーム設定で名前を変えると切替の表示も替わり、退出すると一覧を読み直して入口へ戻る", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValue(teams);
  openShell("/t/a/team", listTeams);
  fireEvent.change(await screen.findByLabelText("チームの名前"), { target: { value: "新しい名前" } });
  fireEvent.click(within(screen.getByRole("region", { name: "名前" })).getByRole("button", { name: "保存" }));
  await screen.findByText("名前を変えました。");
  expect(settings.rename).toHaveBeenCalledWith("a", "新しい名前");
  expect(screen.getByRole("button", { name: /チームを切り替え/ }).textContent).toContain("新しい名前");
  listTeams.mockResolvedValue(teams.slice(1));
  fireEvent.click(screen.getByRole("button", { name: "このチームから退出" }));
  fireEvent.click(screen.getByRole("button", { name: "退出する" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /チームを切り替え/ }).textContent).toContain("チームB"));
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("今日");
  expect(listTeams).toHaveBeenCalledTimes(2);
});
