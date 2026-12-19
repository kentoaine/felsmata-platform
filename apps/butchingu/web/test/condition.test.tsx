import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConditionPage } from "../src/ConditionPage";
import type { ConditionRepository, MemberCondition } from "../src/conditions";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const at = "2026-12-10T09:05:00+09:00";
const members: MemberCondition[] = [
  { id: "hidden", name: "メンバーA", state: "hidden" },
  { id: "good", name: "メンバーB", state: "shared", level: "good", axes: { sleep: "high", schedule: "low" }, updatedAt: at },
  { id: "waiting", name: "メンバーC", state: "waiting" },
  { id: "overall", name: "メンバーD", state: "shared", level: "low", axes: null, updatedAt: "2026-12-09T23:40:00Z" },
  { id: "steady", name: "メンバーE", state: "shared", level: "steady", axes: { sleep: "low", schedule: null }, updatedAt: at },
  { id: "low", name: "メンバーF", state: "shared", level: "low", axes: { sleep: "mid", schedule: "mid" }, updatedAt: at },
];
function open(load: ConditionRepository["load"] = () => Promise.resolve(members)) {
  const repository = { load: vi.fn(load) };
  render(<ConditionPage groupId="g" userId="good" repository={repository} />);
  return repository;
}
const rows = () => screen.getAllByRole("row").slice(1);
const cells = (name: string) => within(screen.getByRole("row", { name: new RegExp(name) })).getAllByRole("cell").map(cell => cell.textContent);

it("余裕が少ない順に並べ、更新待ちと非公開を最後に置く", async () => {
  open();
  await screen.findByRole("table");
  expect(rows().map(row => within(row).getByRole("rowheader").textContent)).toEqual(
    ["DメンバーD", "FメンバーF", "EメンバーE", "BメンバーB（あなた）", "CメンバーC", "AメンバーA"]);
  expect(screen.getByText(/^12月10日（木）・最終更新 9:05$/)).toBeTruthy();
  const summary = within(screen.getByRole("region", { name: "チームの余裕" }));
  expect(summary.getByText("共有 4人 / 全 6人")).toBeTruthy();
  expect(summary.getAllByRole("listitem").map(item => item.textContent)).toEqual(
    ["余裕あり1人", "いつもどおり1人", "余裕は少なめ2人", "非公開・更新待ち2人"]);
});

it("3つの状態を出し分け、軸の段階が無い人には出ているものだけを言う", async () => {
  open();
  await screen.findByRole("table");
  expect(cells("メンバーB")).toEqual(["余裕あり", "長め", "ゆとりほぼなし", "9:05"]);
  expect(cells("メンバーE")).toEqual(["いつもどおり", "短め", "", "9:05"]);
  expect(cells("メンバーF")).toEqual(["余裕は少なめ", "基準付近", "ゆとり少なめ", "9:05"]);
  expect(cells("メンバーD")).toEqual(["余裕は少なめ", "軸の段階なし", "8:40"]);
  expect(document.body.textContent).not.toContain("総合だけ");
  expect(cells("メンバーC")).toEqual(["更新待ち", "", "", "—"]);
  expect(cells("メンバーA")).toEqual(["非公開", "", "", "—"]);
  expect(screen.getByRole("cell", { name: "長め" }).getAttribute("title")).toBe("睡眠 長め");
  expect(screen.getByText("これは今日の余裕の目安で、体の状態を判定するものではありません。")).toBeTruthy();
});

it("点数・回復・断定や急かす言い方を出さず、範囲を変える操作を置かない", async () => {
  open();
  await screen.findByRole("table");
  const text = document.body.textContent ?? "";
  for (const word of ["点", "スコア", "score", "回復", "疲れ", "ストレス", "休むべき", "！", "!", "診断", "%"]) expect(text).not.toContain(word);
  expect(text).not.toMatch(/\d+(\.\d+)?\s*(人中|位)/);
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(document.body.innerHTML).not.toMatch(/score|recovery/i);
});

it("読み込みに失敗したら再試行でき、前面に戻ったときに読み直す", async () => {
  const repository = open(vi.fn<ConditionRepository["load"]>().mockRejectedValueOnce(new Error()).mockResolvedValue(members));
  fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "再試行" }));
  await screen.findByRole("table");
  expect(repository.load).toHaveBeenCalledTimes(2);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(screen.getByRole("status").textContent).toBe("状態を読み込み中");
  await screen.findByRole("table");
  expect(repository.load).toHaveBeenCalledTimes(3);
  expect(repository.load).toHaveBeenLastCalledWith("g");
});

it("開いたまま東京の 4 時を過ぎたら読み直し、見出しの日付を変える", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T18:59:00Z"));
  const repository = open();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText(/^12月9日（水）/)).toBeTruthy();
  expect(repository.load).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
  expect(repository.load).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(repository.load).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/^12月10日（木）/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(86_399_999); });
  expect(repository.load).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(repository.load).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/^12月11日（金）/)).toBeTruthy();
});

it("閉じたら 4 時の読み直しを止める", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T18:59:00Z"));
  const repository = open();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  cleanup();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(repository.load).toHaveBeenCalledTimes(1);
});

it("停止中のチームでは読み込まない", () => {
  const repository = { load: vi.fn<ConditionRepository["load"]>() };
  render(<ConditionPage groupId="g" userId="a" stopped repository={repository} />);
  expect(screen.getByRole("status").textContent).toBe("停止中のチームでは状態を表示しません。");
  expect(repository.load).not.toHaveBeenCalled();
});

it.each([
  ["hidden", "あなたの段階は、このチームに見えていません。", "/t/g/share"],
  ["waiting", "今日のあなたの余裕は、iPhone の FELSMATA で記録すると更新されます。Web からは記録できません。", null],
  ["good", null, null],
] as const)("自分が %s のときの次の一手", async (userId, note, link) => {
  render(<MemoryRouter><ConditionPage groupId="g" userId={userId} repository={{ load: () => Promise.resolve(members) }} /></MemoryRouter>);
  await screen.findByRole("table");
  const shown = document.querySelector(".condition-next");
  expect(shown?.firstChild?.textContent ?? null).toBe(note);
  expect(screen.queryByRole("link", { name: "共有範囲を選ぶ" })?.getAttribute("href") ?? null).toBe(link);
});
