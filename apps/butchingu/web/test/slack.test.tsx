import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { slack } from "../src/slack";
import { SlackPage } from "../src/SlackPage";
import { takeSlackCallback } from "../src/slack-callback";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const group = "00000000-0000-4000-8000-000000000001";
const base = `/v1/groups/${group}/slack`;
const installed = { connected: true, provider: "slack", workspace_name: "サンプル", channel_name: null, revision: 1, status: "active" };
const member = (role: string) => ({ members: [{ user_id: "me", role, status: "active" }] });
function open(stopped = false) { render(<SlackPage groupId={group} userId="me" stopped={stopped} />); }
afterEach(() => {
  cleanup();
  request.mockReset();
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

it.each(["owner", "member"])("未接続なら owner だけに導入ボタンを表示する %s", async role => {
  request.mockResolvedValueOnce(Response.json({ connected: false })).mockResolvedValueOnce(Response.json(member(role)));
  open();
  if (role === "owner") expect(await screen.findByRole("button", { name: "Slack に追加" })).toBeTruthy();
  else {
    expect(await screen.findByText("owner が接続できます。")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  }
  expect(request).toHaveBeenCalledTimes(2);
});

it("member は接続と投稿先を確認できる", async () => {
  request.mockResolvedValueOnce(Response.json({ ...installed, channel_name: "team" }))
    .mockResolvedValueOnce(Response.json(member("member")));
  open();
  await screen.findByText("サンプル");
  expect(screen.getByText(/#team/)).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it("owner が Bot の追加後に候補を更新し、投稿先を保存して解除できる", async () => {
  request.mockResolvedValueOnce(Response.json(installed)).mockResolvedValueOnce(Response.json(member("owner")))
    .mockResolvedValueOnce(Response.json({ channels: [] }))
    .mockResolvedValueOnce(Response.json({ channels: [{ id: "C1", name: "team" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 204 }));
  open();
  await screen.findByText("チャンネルに Bot を追加してください。");
  fireEvent.click(screen.getByRole("button", { name: "チャンネルを再読み込み" }));
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "C1" } });
  fireEvent.click(screen.getByRole("button", { name: "投稿先を保存" }));
  await screen.findByText("現在の投稿先 #team");
  expect(request).toHaveBeenCalledWith(base + "/channel", { method: "PUT",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel_id: "C1", channel_name: "team" }) });
  fireEvent.click(screen.getByRole("button", { name: "接続を解除" }));
  await screen.findByRole("button", { name: "Slack に追加" });
  expect(request).toHaveBeenCalledWith(base, { method: "DELETE" });
});

it("保存済みの投稿先は名前で選ばれ、同じ投稿先は保存しない", async () => {
  request.mockResolvedValueOnce(Response.json({ ...installed, channel_name: "team" })).mockResolvedValueOnce(Response.json(member("owner")))
    .mockResolvedValueOnce(Response.json({ channels: [{ id: "C0", name: "other" }, { id: "C1", name: "team" }] }));
  open();
  const select = await screen.findByRole<HTMLSelectElement>("combobox");
  expect(select.value).toBe("C1");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "投稿先を保存" }).disabled).toBe(true);
  fireEvent.change(select, { target: { value: "C0" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "投稿先を保存" }).disabled).toBe(false);
});

it("停止中のチームでも owner は解除だけできる", async () => {
  request.mockResolvedValueOnce(Response.json({ ...installed, channel_name: "team" })).mockResolvedValueOnce(Response.json(member("owner")))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  open(true);
  fireEvent.click(await screen.findByRole("button", { name: "接続を解除" }));
  await screen.findByText("停止中のチームです。");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(request).toHaveBeenCalledWith(base, { method: "DELETE" });
  expect(request).toHaveBeenCalledTimes(3);
});

it("トークンが失効した接続は再接続を案内し、owner に再接続を出す", async () => {
  request.mockResolvedValueOnce(Response.json({ ...installed, channel_name: "team", status: "reconnect_required" }))
    .mockResolvedValueOnce(Response.json(member("owner")));
  open();
  expect(await screen.findByText("Slack との接続が切れています。再接続してください。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Slack に再接続" })).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it("導入 URL は Slack の OAuth に限る", async () => {
  const url = "https://slack.com/oauth/v2/authorize?state=example";
  request.mockResolvedValueOnce(Response.json({ url })).mockResolvedValueOnce(Response.json({ url: "https://other.invalid/" }));
  expect(await slack.install(group)).toBe(url);
  expect(request).toHaveBeenCalledWith(base + "/install", { method: "POST" });
  await expect(slack.install(group)).rejects.toThrow();
});

it("Slack の戻りは直ちに履歴から消し、Google の戻りは維持する", () => {
  window.history.replaceState(null, "", "/slack/callback?code=example&state=once");
  expect(takeSlackCallback()).toEqual({ code: "example", state: "once", fromUrl: true });
  expect(window.location.search).toBe("");
  window.history.replaceState(null, "", "/?code=google");
  expect(takeSlackCallback()).toBeNull();
  expect(window.location.search).toBe("?code=google");
});

it("ログインをはさんで /slack/callback に戻っても、残した code と state で続けられる", () => {
  window.history.replaceState(null, "", "/slack/callback?code=example&state=once");
  takeSlackCallback();
  window.history.replaceState(null, "", "/slack/callback?code=google");
  expect(takeSlackCallback()).toEqual({ code: "example", state: "once", fromUrl: false });
  expect(window.location.search).toBe("?code=google");
});

it("Slack が戻り先の不一致で断ったら、直す場所を出し、残した code を消す", async () => {
  vi.resetModules();
  window.history.replaceState(null, "", "/slack/callback?code=example&state=once");
  const { SlackCallbackPage } = await import("../src/SlackPage");
  const { hasPendingSlackCallback } = await import("../src/slack-callback");
  const api = await import("../src/api");
  vi.mocked(api.apiRequest).mockRejectedValueOnce(new api.ApiError(Response.json({ error: "slack_redirect_mismatch" }, { status: 502 }), "POST"));
  render(<MemoryRouter initialEntries={["/slack/callback"]}><Routes>
    <Route path="/slack/callback" element={<SlackCallbackPage />} />
  </Routes></MemoryRouter>);
  expect(await screen.findByText(/Redirect URLs/)).toBeTruthy();
  expect(hasPendingSlackCallback()).toBe(false);
});

it("コールバックは1回だけ完了し、応答のグループのコネクタへ戻す", async () => {
  vi.resetModules();
  window.history.replaceState(null, "", "/slack/callback?code=example&state=once");
  const { SlackCallbackPage } = await import("../src/SlackPage");
  const api = vi.mocked((await import("../src/api")).apiRequest);
  api.mockResolvedValueOnce(Response.json({ group_id: group }));
  expect(window.location.search).toBe("");
  render(<StrictMode><MemoryRouter initialEntries={["/slack/callback"]}><Routes>
    <Route path="/slack/callback" element={<SlackCallbackPage />} />
    <Route path={`/t/${group}/connectors`} element={<p>接続したチーム</p>} />
  </Routes></MemoryRouter></StrictMode>);
  await waitFor(() => expect(screen.getByText("接続したチーム")).toBeTruthy());
  expect(api).toHaveBeenCalledExactlyOnceWith("/v1/groups/slack/complete", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "example", state: "once" }) });
});
