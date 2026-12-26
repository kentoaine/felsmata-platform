import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConditionPage } from "../../src/conditions/ConditionPage";
import * as api from "../../src/api";
import type { ConditionRepository, MemberCondition, WeeklyLoadData, WeeklyLoadRepository } from "../../src/conditions/conditions";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
const workload: WeeklyLoadData = {
  week: { start: "2026-12-07", end: "2026-12-13" },
  members: [
    { userId: "hidden", share: "hidden", meetingMinutes: 600, dueTasks: 1, openTasks: 4, load: "heavy" },
    { userId: "good", share: "shared", level: "good", meetingMinutes: 240, dueTasks: 1, openTasks: 3, load: "normal" },
    { userId: "waiting", share: "waiting", meetingMinutes: 0, dueTasks: 0, openTasks: 0, load: "light" },
  ],
};
function open(load: ConditionRepository["load"] = () => Promise.resolve(members),
  loadWeek: WeeklyLoadRepository["load"] = () => Promise.resolve(workload), userId = "good") {
  const repository = { load: vi.fn(load) };
  render(<MemoryRouter><ConditionPage groupId="g" userId={userId} repository={repository} loadRepository={{ load: loadWeek }} /></MemoryRouter>);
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

const missing = { day: "2026-12-10", level: null, score: null, updated_at: null };
const synced = { ...missing, level: "steady", score: 72, updated_at: at };
const guide = { name: "今日の余力はまだ届いていません" };
const emptyWeek = () => Promise.resolve({ ...workload, members: [] });

it.each(["hidden", "waiting"])("本人の今日の記録がない場合だけ iPhone の手順を案内し、同期後は隠す（%s）", async userId => {
  const request = vi.spyOn(api, "apiRequest").mockResolvedValueOnce(Response.json(missing)).mockResolvedValueOnce(Response.json(synced));
  open(undefined, emptyWeek, userId);
  const panel = await screen.findByRole("region", guide);
  expect(request.mock.calls).toEqual([["/v1/condition/today", {}, userId]]);
  expect(panel.textContent).toMatch(/iPhone の FELSTUNING.*同じアカウント.*ホーム/);
  expect(panel.textContent).toContain("共有を許可すると、チームには余力の段階だけが自動で届きます。健康の実測値は届きません。");
  expect(within(panel).getByRole("link", { name: "共有設定を開く" }).getAttribute("href")).toBe("/t/g/settings#share");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.queryByRole("region", guide)).toBeNull();
  expect(document.body.textContent).not.toContain("72");
});

it("非公開でも同期済み、応答に欠けがあるとき、通信失敗のときは連携の案内を出さない", async () => {
  const request = vi.spyOn(api, "apiRequest").mockResolvedValueOnce(Response.json(synced))
    .mockResolvedValueOnce(Response.json({ ...synced, level: null })).mockRejectedValueOnce(new Error());
  open(undefined, emptyWeek, "hidden");
  for (let pass = 1; pass <= 3; pass++) {
    if (pass > 1) fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(pass));
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.queryByRole("region", guide)).toBeNull();
    expect(document.body.textContent).not.toContain("72");
  }
});

it("ほかの人が更新待ちでも、本人の段階が届いていれば個人の記録を取得しない", async () => {
  const request = vi.spyOn(api, "apiRequest");
  open();
  await screen.findByRole("table");
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", guide)).toBeNull();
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

it("週の範囲とメンバーごとの負荷を示し、会議時間と期限の件数を未完了の総数から区別する", async () => {
  const load = vi.fn<WeeklyLoadRepository["load"]>().mockResolvedValue(workload);
  open(undefined, load);
  const section = within(await screen.findByRole("region", { name: "今週の負荷" }));
  await section.findByText("詰まり気味");
  expect(load.mock.calls).toEqual([["g"]]);
  expect(section.getAllByRole("time").map(time => time.getAttribute("datetime"))).toEqual(["2026-12-07", "2026-12-13"]);
  const rows = section.getAllByRole("listitem").map(item => item.textContent);
  expect(rows).toEqual(expect.arrayContaining([
    expect.stringMatching(/メンバー hidden.*詰まり気味.*会議 600分.*未完了 4件.*今週が期限 1件/),
    expect.stringMatching(/メンバー good（あなた）.*ふつう.*会議 240分.*未完了 3件.*今週が期限 1件/),
    expect.stringMatching(/メンバー waiting.*余裕あり.*会議 0分.*未完了 0件.*今週が期限 0件/),
  ]));
});

it("負荷の API が 404 でもコンディションを読み、前面に戻ったら再取得する", async () => {
  const load = vi.fn<WeeklyLoadRepository["load"]>().mockRejectedValueOnce(new api.ApiRequestError("GET", 404)).mockResolvedValue(workload);
  open(undefined, load);
  await screen.findByText("今週の負荷は現在表示できません。");
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await screen.findByText("詰まり気味");
  expect(load).toHaveBeenCalledTimes(2);
});

it("負荷の再試行ではコンディションを読み直さない", async () => {
  const load = vi.fn<WeeklyLoadRepository["load"]>().mockRejectedValueOnce(new Error()).mockResolvedValue(workload);
  const conditions = open(undefined, load);
  fireEvent.click(await screen.findByRole("button", { name: "負荷を再読み込み" }));
  await screen.findByText("詰まり気味");
  expect(conditions.load).toHaveBeenCalledTimes(1);
});

it("日曜から月曜に変わる日本時間の0時に今週の負荷を更新する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-13T14:59:59Z"));
  const next = { week: { start: "2026-12-14", end: "2026-12-20" }, members: [] };
  const load = vi.fn<WeeklyLoadRepository["load"]>().mockResolvedValueOnce(workload).mockResolvedValue(next);
  open(undefined, load);
  await act(async () => { await vi.advanceTimersByTimeAsync(999); });
  expect(screen.getByText("詰まり気味")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("詰まり気味")).toBeNull();
  expect(screen.getByText("表示するメンバーはいません。")).toBeTruthy();
});

it("停止中のチームでは読み込まない", () => {
  const repository = { load: vi.fn<ConditionRepository["load"]>() };
  const loadRepository = { load: vi.fn<WeeklyLoadRepository["load"]>() };
  render(<ConditionPage groupId="g" userId="a" stopped repository={repository} loadRepository={loadRepository} />);
  expect(screen.getByRole("status").textContent).toBe("停止中のチームでは状態を表示しません。");
  expect(repository.load).not.toHaveBeenCalled();
  expect(loadRepository.load).not.toHaveBeenCalled();
});
