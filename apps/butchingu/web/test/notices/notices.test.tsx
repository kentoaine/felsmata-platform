import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, apiRequest, json } from "../../src/api";
import { NoticeCard } from "../../src/notices/NoticeCard";
import { getNotice } from "../../src/notices/notices";
import { SettingsPage, type SettingsApi } from "../../src/settings/SettingsPage";
import type { Team } from "../../src/teams/teams";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const groupId = "00000000-0000-4000-8000-000000000001";
const path = `/v1/groups/${groupId}/notice`;
const destinations = [
  { provider: "slack", revision: 2, workspace_name: "作業場", channel_name: "連絡" },
  { provider: "discord", revision: 3, workspace_name: "サーバー", channel_name: "お知らせ" },
  { provider: "line", revision: 1, workspace_name: "研究会", channel_name: "研究会" },
];
const preview = "サンプルさんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。";
const off = { status: "off", scope: "overall", destinations, preview, preview_id: "a".repeat(64) };
const enabled = { ...off, status: "enabled" };
const reply = (value: object) => request.mockResolvedValueOnce(Response.json(value));
const toggle = () => screen.getByRole<HTMLButtonElement>("switch", { name: "コンディションが低い日にチームへ知らせる" });
const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: "この内容で知らせる" });
const consent = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /外部AIのJev/u });
async function open(value: object = off) {
  reply(value);
  render(<MemoryRouter><NoticeCard groupId={groupId} /></MemoryRouter>);
  await screen.findByRole("switch");
}

afterEach(() => { cleanup(); request.mockReset(); vi.restoreAllMocks(); });

it("初期はオフ。3つの投稿先と文面を見て Jev に同意したあとだけ、確認した版をまとめて送る", async () => {
  await open();
  expect(request).toHaveBeenCalledExactlyOnceWith(path);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(/会議の辞退の連絡ではありません/u).textContent).toContain("無理ぽ");
  fireEvent.click(toggle());
  const list = within(screen.getByRole("list", { name: "投稿先" }));
  expect(list.getAllByRole("listitem").map(item => item.textContent))
    .toEqual(["Slack作業場 / #連絡", "Discordサーバー / #お知らせ", "LINE研究会"]);
  expect(screen.getByText(preview)).toBeTruthy();
  expect(screen.getByText(/各投稿先に1回まで/u).textContent).toContain("投稿済みの通知は残ります");
  expect(consent().checked).toBe(false);
  expect(consent().parentElement?.textContent).toContain("総合の段階");
  expect(consent().parentElement?.textContent).not.toMatch(/睡眠|予定/u);
  expect(confirm().disabled).toBe(true);
  fireEvent.click(consent());
  expect(confirm().disabled).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  reply(enabled);
  fireEvent.click(confirm());
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
  expect(request).toHaveBeenLastCalledWith(path, json("PUT", {
    enabled: true, preview_id: off.preview_id, notice_version: "notice-v1", judge_version: "notice-jev-v1",
    targets: { slack: 2, discord: 3, line: 1 },
  }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  reply(off);
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  expect(request).toHaveBeenLastCalledWith(path, json("PUT", { enabled: false }));
});

it("軸の範囲を伝え、取り消した確認は引き継がない", async () => {
  await open({ ...off, scope: "axes" });
  fireEvent.click(toggle());
  expect(consent().parentElement?.textContent).toContain("総合・睡眠・予定");
  fireEvent.click(consent());
  fireEvent.click(screen.getByRole("button", { name: "やめる" }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(toggle());
  expect(consent().checked).toBe(false);
  expect(confirm().disabled).toBe(true);
});

it("画面に戻ったときに投稿先を読み直し、確認中のチェックを引き継がない", async () => {
  await open();
  fireEvent.click(toggle());
  fireEvent.click(consent());
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  reply({ ...off, status: "destination_changed", destinations: [{ ...destinations[1], revision: 4, channel_name: "新しい連絡先" }] });
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText("新しい連絡先");
  expect(screen.queryByText(preview)).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("投稿先が変わった");
  fireEvent.click(screen.getByRole("button", { name: "もう一度確かめる" }));
  expect(consent().checked).toBe(false);
  expect(confirm().disabled).toBe(true);
  expect(request.mock.calls).toEqual([[path], [path]]);
});

it("保存中の変更は新しい投稿先を表示し、もう一度確認するまで送らない", async () => {
  await open();
  fireEvent.click(toggle());
  fireEvent.click(consent());
  const current = { ...off, destinations: [{ ...destinations[0], revision: 4, channel_name: "変更後" }], preview_id: "b".repeat(64) };
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: "notice_changed", current }, { status: 409 }), "PUT"));
  fireEvent.click(confirm());
  await screen.findByText("変更後");
  expect(screen.queryByText("連絡")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("確認中に");
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "もう一度確かめる" }));
  expect(consent().checked).toBe(false);
  expect(confirm().disabled).toBe(true);
  fireEvent.click(consent());
  reply({ ...current, status: "enabled" });
  fireEvent.click(confirm());
  await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
  expect(request).toHaveBeenLastCalledWith(path, json("PUT", {
    enabled: true, preview_id: current.preview_id, notice_version: "notice-v1", judge_version: "notice-jev-v1",
    targets: { slack: 4 },
  }));
});

it.each(["destination_changed", "consent_required"])("失効した通知はオフで、投稿せずに同意を取り消せる %s", async status => {
  await open({ ...off, status });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("status").textContent).toMatch(/投稿先が変わった|もう一度確認/u);
  expect(screen.getByRole("button", { name: "もう一度確かめる" })).toBeTruthy();
  reply(off);
  fireEvent.click(screen.getByRole("button", { name: "同意を取り消す" }));
  await waitFor(() => expect(screen.queryByText("同意を取り消す")).toBeNull());
  expect(request).toHaveBeenLastCalledWith(path, json("PUT", { enabled: false }));
});

it("未接続ならこのチームのコネクタに案内する", async () => {
  await open({ ...off, destinations: [] });
  expect(toggle().disabled).toBe(true);
  expect(screen.getByText(/投稿先が設定されていません/u)).toBeTruthy();
  expect(screen.getByRole("link", { name: "コネクタを確認" }).getAttribute("href")).toBe(`/t/${groupId}/connectors`);
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("非公開や共有の同意が無効な間は有効にできない", async () => {
  await open({ ...off, scope: "hidden" });
  expect(toggle().disabled).toBe(true);
  expect(screen.getByText(/段階を共有/u)).toBeTruthy();
  expect(screen.queryByText(preview)).toBeNull();
});

it("保存結果が読めないときは成功を出さず、再読込でいまの設定を確認する", async () => {
  await open(enabled);
  request.mockRejectedValueOnce(new Error("connection lost"));
  fireEvent.click(toggle());
  const retry = await screen.findByRole("button", { name: "通知設定を読み直す" });
  expect(screen.queryByRole("switch")).toBeNull();
  reply(enabled);
  fireEvent.click(retry);
  await screen.findByRole("switch");
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(request.mock.calls.map(([, init]) => init?.method)).toEqual([undefined,"PUT",undefined]);
});

it("チームの切替と全チーム非公開で確認内容を破棄し、停止中のチームには表示しない", async () => {
  const first: Team = { id: groupId, name: "試作", join_approval: "none" };
  const next: Team = { ...first, id: "other", name: "別チーム" };
  const api: SettingsApi = {
    getShare: () => Promise.resolve({ scope: "overall", policy_version: "policy", confirmed_at: null, consent_current: true }),
    listShares: () => Promise.resolve([]), hideAllShares: () => Promise.resolve(new Response(null, { status: 204 })),
    saveShare: vi.fn(), loadMyCondition: vi.fn(),
    muripo: { consents: vi.fn(), setConsent: vi.fn() },
  };
  const page = (team: Team) => <MemoryRouter><SettingsPage team={team} teams={[first,next]} userId="me" hash="#share"
    title="共有設定" onSignOut={vi.fn()} api={api} /></MemoryRouter>;
  reply(off);
  const view = render(page(first));
  fireEvent.click(await screen.findByRole("switch"));
  fireEvent.click(consent());
  reply({ ...off, scope: "axes" });
  view.rerender(page(next));
  await screen.findByRole("switch");
  expect(request).toHaveBeenLastCalledWith("/v1/groups/other/notice");
  expect(screen.queryByText(preview)).toBeNull();
  fireEvent.click(toggle());
  expect(consent().checked).toBe(false);
  reply({ ...off, scope: "hidden" });
  fireEvent.click(screen.getByRole("button", { name: /すべて非公開にする/u }));
  fireEvent.click(screen.getByRole("button", { name: "非公開にする" }));
  await screen.findByText(/段階を共有/u);
  expect(toggle().disabled).toBe(true);
  expect(screen.queryByText(preview)).toBeNull();
  view.rerender(page({ ...next, status: "stopped" }));
  expect(screen.queryByRole("switch")).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  expect(api.muripo.consents).not.toHaveBeenCalled();
  expect(api.muripo.setConsent).not.toHaveBeenCalled();
});

it("許可外の情報や重複した投稿先のある応答を使わない", async () => {
  for (const extra of [{ score: 40 }, { destinations: [...destinations, destinations[0]] },
    { destinations: [{ ...destinations[0], token_cipher: "fixture" }] }]) {
    reply({ ...off, ...extra });
    await expect(getNotice(groupId)).rejects.toThrow();
  }
});
