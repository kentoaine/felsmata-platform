import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConditionRepository, MemberCondition } from "../src/conditions";
import type { Connection } from "../src/connectors";
import { meetingDate, type Meeting, type MeetingRepository } from "../src/meetings";
import type { LoadMyCondition } from "../src/myCondition";
import type { Member, Task, TaskRepository } from "../src/tasks";
import { TodayPage, type ListConnectors } from "../src/TodayPage";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T03:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const hour = 3_600_000;
const count = (region: HTMLElement) => region.querySelector(".today-count")?.textContent;
const meeting = (id: string, title: string, start: number, end: number, participantIds = ["me", "b"]): Meeting => ({
  id, groupId: "g", title, startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(),
  meetingUrl: null, participantIds, createdBy: "me",
});
const conditions: MemberCondition[] = [
  { id: "me", name: "メンバー me", state: "hidden" },
  { id: "b", name: "メンバー b", state: "shared", level: "low", axes: null, updatedAt: "2026-12-20T00:00:00Z" },
  { id: "c", name: "メンバー c", state: "waiting" },
];
const task = (id: string, assigneeIds: string[], status: Task["status"] = "todo"): Task => ({
  id, groupId: "g", kind: "team", title: id, typeId: "t", status, createdBy: "me", assigneeIds,
});
const unset = (provider: Connection["provider"]): Connection => ({ provider, connected: false, status: "not_configured" });
interface Overrides {
  meetings?: Meeting[]; failing?: "meetings" | "conditions" | "tasks"; conditions?: MemberCondition[]; members?: Member[];
  recorded?: boolean; connectors?: Connection[];
}
function repositories(overrides: Overrides = {}) {
  const now = Date.now();
  const list = overrides.meetings ?? [
    meeting("past", "朝の確認", now - 2 * hour, now - hour), meeting("next", "週次の進捗確認", now + hour, now + 2 * hour),
    meeting("tomorrow", "明日の会", now + 30 * hour, now + 31 * hour),
  ];
  const fail = (name: string) => overrides.failing === name;
  const loads = {
    meetings: vi.fn<MeetingRepository["load"]>(() => fail("meetings") ? Promise.reject(new Error())
      : Promise.resolve({ meetings: list, members: [], hasMore: false })),
    conditions: vi.fn<ConditionRepository["load"]>(() => fail("conditions") ? Promise.reject(new Error())
      : Promise.resolve(overrides.conditions ?? conditions)),
    tasks: vi.fn<TaskRepository["load"]>(() => fail("tasks") ? Promise.reject(new Error()) : Promise.resolve({
      tasks: [task("a", []), task("b", ["me"]), task("c", []), task("d", [], "done")], types: [], members: overrides.members ?? [],
      taskLinks: new Map(),
    })),
    myCondition: vi.fn<LoadMyCondition>(() => Promise.resolve(overrides.recorded
      ? { day: "2026-12-20", level: "steady", score: 50, updatedAt: "2026-12-20T00:00:00Z" } : null)),
    connectors: vi.fn<ListConnectors>(() => Promise.resolve({
      connectors: overrides.connectors ?? [unset("slack"), unset("discord"), unset("line")],
    })),
  };
  return loads;
}
const open = (loads: ReturnType<typeof repositories>, readOnly = false, googleLogin = false) => render(<MemoryRouter>
  <TodayPage groupId="g" userId="me" readOnly={readOnly} googleLogin={googleLogin} meetings={{ load: loads.meetings }}
    conditions={{ load: loads.conditions }} tasks={{ load: loads.tasks }} myCondition={loads.myCondition} connectors={loads.connectors} />
</MemoryRouter>);

it("今日の会議に無理ぽの入口を出し、メンバーの段階と担当のいないタスクの数を出す", async () => {
  open(repositories());
  const region = await screen.findByRole("region", { name: "今日の会議" });
  const meetings = within(region);
  await meetings.findByText("週次の進捗確認");
  expect(meetingDate(Date.now())).toBe("2026-12-20");
  expect(meetings.queryByText("明日の会")).toBeNull();
  expect(count(region)).toBe("2件");
  expect(meetings.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/t/g/meetings/next/muripo"]);
  expect(meetings.getByRole("link", { name: "「週次の進捗確認」を無理ぽする" })).toBeTruthy();
  expect(meetings.getByText("終了")).toBeTruthy();
  const members = within(screen.getByRole("region", { name: "メンバー" }));
  expect(members.getAllByRole("listitem").map(item => item.textContent)).toEqual([
    expect.stringContaining("余裕は少なめ"), expect.stringContaining("更新待ち"), expect.stringMatching(/^.あなた.*非公開$/),
  ]);
  expect(members.getByRole("link", { name: "共有範囲を選ぶ" }).getAttribute("href")).toBe("/t/g/share");
  const taskRegion = await screen.findByRole("region", { name: "担当のいないタスク" });
  const tasks = within(taskRegion);
  await tasks.findByRole("link", { name: "配分を見る" });
  expect(count(taskRegion)).toBe("2件");
  expect(tasks.getByRole("link", { name: "配分を見る" }).getAttribute("href")).toBe("/t/g/tasks");
  expect(screen.getByText(/判定するものではありません/)).toBeTruthy();
});

it("会議がない日と停止中のチームでは、無理ぽと配分の入口を出さない", async () => {
  open(repositories({ meetings: [] }), true);
  expect(await screen.findByText("今日の会議はありません。")).toBeTruthy();
  expect(screen.getByRole("link", { name: "会議を見る" }).getAttribute("href")).toBe("/t/g/meetings");
  await screen.findByText("担当のいないタスク");
  expect(screen.queryByRole("link", { name: "配分を見る" })).toBeNull();
});

it.each([["meetings", "会議"], ["conditions", "余裕"], ["tasks", "タスク"]] as const)("%s の失敗はその欄だけに出し、再試行で読み直す", async (failing, what) => {
  const loads = repositories({ failing });
  open(loads);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(`${what}を読み込めませんでした`);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  fireEvent.click(within(alert).getByRole("button", { name: "再試行" }));
  expect(screen.getByRole("status").textContent).toBe(`${what}を読み込み中`);
  expect(loads[failing]).toHaveBeenCalledTimes(2);
});

const owner: Member = { id: "me", name: "メンバー me", role: "owner" };
const peer: Member = { id: "b", name: "メンバー b", role: "member" };
const shared = (id: string): MemberCondition => ({ id, name: `メンバー ${id}`, state: "shared", level: "steady", axes: null,
  updatedAt: "2026-12-20T00:00:00Z" });
async function settled() {
  const tasks = await screen.findByRole("region", { name: "担当のいないタスク" });
  await waitFor(() => expect(count(tasks)).toBe("2件"));
}
const setupRows = (region: HTMLElement) => within(region).getAllByRole("listitem").map(item => ({
  text: item.querySelector("strong")?.textContent, link: item.querySelector("a")?.getAttribute("href") ?? null,
}));

it("作ったばかりのチームでは、準備の項目を順に出し、各項目から該当ページへ進める", async () => {
  open(repositories({
    meetings: [], members: [owner], conditions: [{ id: "me", name: "メンバー me", state: "hidden" }],
    connectors: [{ provider: "slack", connected: false, status: "disconnected" }, unset("discord"), unset("line")],
  }), false, true);
  const region = await screen.findByRole("region", { name: "はじめに" });
  expect(within(region).getByLabelText("5件中0件済み").textContent).toBe("0/ 5");
  expect(setupRows(region)).toEqual([
    { text: "メンバーを招待", link: "/t/g/members" },
    { text: "あなたの共有範囲", link: "/t/g/share" },
    { text: "今日の余裕を記録", link: null },
    { text: "会議を登録", link: "/t/g/meetings" },
    { text: "連携先を選ぶ", link: "/t/g/connectors" },
  ]);
  expect(within(region).getByRole("link", { name: "Google カレンダーから読み込む" })).toBeTruthy();
  expect(within(region).getByText(/Web からは記録できません/)).toBeTruthy();
});

it("済んだ項目は出さず、サーバー側で使えない連携先は項目にしない", async () => {
  open(repositories({ members: [owner, peer], conditions: [{ id: "me", name: "メンバー me", state: "hidden" }, shared("b")], meetings: [] }));
  const region = await screen.findByRole("region", { name: "はじめに" });
  expect(within(region).getByLabelText("4件中1件済み")).toBeTruthy();
  expect(setupRows(region).map(row => row.text)).toEqual(["あなたの共有範囲", "今日の余裕を記録", "会議を登録"]);
  expect(within(region).getByRole("link", { name: "会議を登録" })).toBeTruthy();
});

it.each([
  ["一度きりの準備がすべて済んだ owner", { members: [owner, peer], conditions: [{ id: "me", name: "メンバー me", state: "waiting" as const }] }],
  ["共有を選んだ member", { members: [{ ...owner, role: "member" as const }], conditions: [shared("me")], recorded: true }],
])("%s には出さない（会議と今日の記録だけが残っていても）", async (_, overrides) => {
  open(repositories({ meetings: [], ...overrides }));
  await settled();
  expect(await screen.findByText("今日の会議はありません。")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "はじめに" })).toBeNull();
});

it("今日の記録がまだのときは、iPhone で記録する案内をメンバーの欄に出す", async () => {
  open(repositories({ members: [owner, peer], conditions: [{ id: "me", name: "メンバー me", state: "waiting" }, shared("b")] }));
  const members = within(await screen.findByRole("region", { name: "メンバー" }));
  expect(members.getByText("iPhone の FELSMATA で今日の余裕を記録すると、ここに出ます。")).toBeTruthy();
});

it("停止中のチームと、読み込みに失敗した欄の項目は出さない", async () => {
  const loads = repositories({ members: [owner], conditions: [{ id: "me", name: "メンバー me", state: "hidden" }] });
  loads.myCondition.mockRejectedValue(new Error());
  loads.connectors.mockRejectedValue(new Error());
  const view = open(loads);
  const region = await screen.findByRole("region", { name: "はじめに" });
  expect(setupRows(region).map(row => row.text)).toEqual(["メンバーを招待", "あなたの共有範囲"]);
  view.unmount();
  open(repositories({ members: [owner], conditions: [{ id: "me", name: "メンバー me", state: "hidden" }] }), true);
  await settled();
  expect(screen.queryByRole("region", { name: "はじめに" })).toBeNull();
});
