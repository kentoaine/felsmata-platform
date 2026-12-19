import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, apiRequest } from "../src/api";
import { connectorProblem, connectors, labels, providers, type Provider } from "../src/connectors";
import { ConnectorsPage } from "../src/ConnectorsPage";
import { callbackPaths, pendingCallbackPath, takeConnectorCallback } from "../src/connector-callback";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const group = "00000000-0000-4000-8000-000000000001";
const base = `/v1/groups/${group}/connectors`;
const active = (provider: Provider, channel_name: string | null = null, revision = 1) => ({
  provider, connected: true, workspace_name: "サンプル", channel_name, revision, status: "active",
});
const available = (provider: Provider) => ({ provider, connected: false, status: "disconnected" });
const region = (provider: Provider) => within(screen.getByRole("region", { name: labels[provider] }));
const reply = (body: object) => request.mockResolvedValueOnce(Response.json(body));
const empty = () => request.mockResolvedValueOnce(new Response(null, { status: 204 }));
function list(owner: boolean, rows: Partial<Record<Provider, object>> = {}) {
  reply({ owner, connectors: providers.map(name => rows[name] ?? available(name)) });
}
function open(stopped = false) { return render(<ConnectorsPage groupId={group} stopped={stopped} />); }
afterEach(() => {
  cleanup();
  request.mockReset();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

it.each([true, false])("未接続なら owner だけに追加ボタンを表示する owner=%s", async owner => {
  list(owner);
  open();
  expect(await screen.findAllByText("未接続")).toHaveLength(3);
  expect(screen.getAllByRole("region").map(row => row.getAttribute("aria-label"))).toEqual(["Slack", "Discord", "LINE"]);
  if (owner) {
    for (const name of ["Slack に追加", "Discord に追加", "LINE をつなぐ"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  } else {
    expect(screen.getByText("接続の管理は owner が行います。")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  }
  expect(request).toHaveBeenCalledExactlyOnceWith(base);
});

it("member は接続と投稿先を確認できる。サーバー側が未設定のサービスは1か所にまとめる", async () => {
  list(false, { slack: active("slack", "team"), discord: { ...available("discord"), status: "not_configured" },
    line: active("line", "トーク") });
  open();
  await screen.findByText("サンプル");
  expect(region("slack").getByText(/#team/)).toBeTruthy();
  expect(region("line").getByText("現在の投稿先 トーク")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Discord" })).toBeNull();
  const pending = within(screen.getByRole("region", { name: "Discord は準備中" }));
  expect(pending.getByText(/いまは追加できません/)).toBeTruthy();
  expect(pending.getAllByRole("listitem").map(item => item.textContent)).toEqual(["Discord"]);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

it.each([true, false])("サーバー側がすべて未設定なら、同じ文を繰り返さず操作も出さない owner=%s", async owner => {
  const unset = (name: Provider) => ({ ...available(name), status: "not_configured" });
  list(owner, { slack: unset("slack"), discord: unset("discord"), line: unset("line") });
  open();
  const pending = within(await screen.findByRole("region", { name: "連携は準備中" }));
  expect(pending.getByText("サーバーの準備が済んでいないため、いまは連携を追加できません。準備が済むと、ここに追加の操作が出ます。"))
    .toBeTruthy();
  expect(pending.getAllByRole("listitem").map(item => item.textContent)).toEqual(["Slack", "Discord", "LINE"]);
  expect(screen.getAllByRole("region")).toHaveLength(1);
  expect(screen.queryByText(/管理者|サーバー未設定|owner が行います/)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each(["slack", "discord"] as const)("%s の候補を更新し、投稿先を保存して解除できる", async name => {
  list(true, { [name]: active(name) });
  const selected = { id: name === "slack" ? "C1" : "123", name: "team" };
  reply({ channels: [], revision: 1, selected_id: null });
  reply({ channels: [selected], revision: 1, selected_id: null });
  empty();
  reply(active(name, "team", 2));
  empty();
  open();
  fireEvent.click(await screen.findByRole("button", { name: "チャンネルを再読み込み" }));
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: selected.id } });
  fireEvent.click(screen.getByRole("button", { name: "投稿先を保存" }));
  await screen.findByText("現在の投稿先 #team");
  expect(request).toHaveBeenCalledWith(`${base}/${name}/channel`, { method: "PUT",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel_id: selected.id, revision: 1 }) });
  fireEvent.click(screen.getByRole("button", { name: "接続を解除" }));
  await region(name).findByRole("button", { name: labels[name] + " に追加" });
  expect(request).toHaveBeenCalledWith(`${base}/${name}?revision=2`, { method: "DELETE" });
});

it("古い画面からの解除が競合したら、新しい接続を表示して判断を待つ", async () => {
  list(true, { line: active("line", "前") });
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: "conflict" }, { status: 409 }), "DELETE"));
  reply(active("line", "次", 2));
  open();
  fireEvent.click(await screen.findByRole("button", { name: "接続を解除" }));
  await screen.findByText("現在の投稿先 次");
  expect(screen.getByRole("alert").textContent).toContain("接続が変わりました");
  expect(request).toHaveBeenCalledWith(base + "/line?revision=1", { method: "DELETE" });
  expect(request).toHaveBeenCalledTimes(3);
});

it("Discord の接続解除後に退出を確認できなかったときは管理者に確認を促す", async () => {
  list(true, { discord: active("discord", "team") });
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: "discord_rate_limited" }, { status: 429 }), "DELETE"));
  open();
  fireEvent.click(await screen.findByRole("button", { name: "接続を解除" }));
  await region("discord").findByText("未接続");
  expect(screen.getByRole("alert").textContent).toContain("Discord の管理者が Bot の退出を確認");
  expect(request).toHaveBeenCalledTimes(2);
});

it("保存前に候補が無効になったら一覧を再取得して選び直せる", async () => {
  list(true, { discord: active("discord") });
  reply({ channels: [{ id: "1", name: "first" }], revision: 1, selected_id: null });
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: "invalid_discord_channel" }, { status: 400 }), "PUT"));
  reply(active("discord"));
  reply({ channels: [{ id: "2", name: "second" }], revision: 1, selected_id: null });
  open();
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "投稿先を保存" }));
  await screen.findByRole("option", { name: "#second" });
  expect(screen.queryByRole("option", { name: "#first" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("候補");
});

it("同名の投稿先を ID で区別し、同じ投稿先は保存しない", async () => {
  list(true, { discord: active("discord", "team") });
  reply({ channels: [{ id: "111", name: "team" }, { id: "222", name: "team" }], selected_id: "222", revision: 1 });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "投稿先を変更" }));
  const select = await screen.findByRole<HTMLSelectElement>("combobox");
  expect(select.value).toBe("222");
  expect(screen.getByRole("option", { name: /111/ })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "投稿先を保存" }).disabled).toBe(true);
  fireEvent.change(select, { target: { value: "111" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "投稿先を保存" }).disabled).toBe(false);
});

it("停止中のチームでも owner は解除だけできる", async () => {
  list(true, { slack: active("slack", "team") });
  empty();
  open(true);
  fireEvent.click(await screen.findByRole("button", { name: "接続を解除" }));
  await region("slack").findByText("未接続");
  expect(screen.getByText("停止中のチームです。")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(providers)("%s の接続が失効したら owner に再接続を出す", async name => {
  list(true, { [name]: { ...active(name, "team"), status: "reconnect_required" } });
  open();
  await screen.findByText("再接続が必要");
  expect(screen.getByRole("button", { name: labels[name] + " に再接続" })).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

it("チャンネルを読み込む間に Bot が外れたら再接続の操作へ切り替える", async () => {
  list(true, { discord: active("discord") });
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: "discord_reconnect_required" }, { status: 409 })));
  open();
  await screen.findByRole("button", { name: "Discord に再接続" });
  expect(screen.queryByRole("combobox")).toBeNull();
});

it.each(["slack", "discord"] as const)("%s の導入 URL はそのサービスの OAuth に限る", async name => {
  const url = (name === "slack" ? "https://slack.com/oauth/v2/authorize" : "https://discord.com/oauth2/authorize") + "?state=example";
  reply({ url });
  reply({ url: "https://other.invalid/" });
  expect(await connectors.install(group, name)).toBe(url);
  expect(request).toHaveBeenCalledWith(`${base}/${name}/install`, { method: "POST" });
  await expect(connectors.install(group, name)).rejects.toThrow();
});

const pair = () => ({
  phrase: "BT-ABCD-EFGH-JKLM", friend_url: "https://line.me/R/ti/p/%40example", expires_at: new Date(Date.now() + 600000).toISOString(),
});
it("LINE の3手順を表示し、合言葉でつながるとポーリングを止める", async () => {
  list(true);
  const data = pair();
  reply(data);
  reply(available("line"));
  reply(active("line", "トーク"));
  open();
  const button = await screen.findByRole("button", { name: "LINE をつなぐ" });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByRole("link").getAttribute("href")).toBe(data.friend_url);
  expect(screen.getByText(data.phrase)).toBeTruthy();
  expect(window.sessionStorage.length).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText(data.phrase)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(region("line").getByText("接続済み")).toBeTruthy();
  expect(screen.queryByText(data.phrase)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(600000));
  expect(request).toHaveBeenCalledTimes(4);
});

it("LINE の投稿先を変更中は、前の revision だけでは完了にしない", async () => {
  list(true, { line: active("line", "前") });
  const data = pair();
  reply(data);
  reply(active("line", "前"));
  reply(active("line", "次", 2));
  open();
  const button = await screen.findByRole("button", { name: "投稿先を変更" });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(0); });
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText(data.phrase)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText("現在の投稿先 次")).toBeTruthy();
  expect(screen.queryByText(data.phrase)).toBeNull();
});

it("LINE の合言葉が期限切れになると表示を消し、再発行できる", async () => {
  list(true);
  const data = pair();
  reply({ ...data, expires_at: new Date(Date.now() + 1500).toISOString() });
  reply(available("line"));
  open();
  const button = await screen.findByRole("button", { name: "LINE をつなぐ" });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(0); });
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole("alert").textContent).toContain("期限");
  expect(screen.queryByText(data.phrase)).toBeNull();
  expect(screen.getByRole("button", { name: "LINE をつなぐ" })).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
});

it("最後のポーリングと期限の間につながった場合も接続済みに切り替える", async () => {
  list(true);
  reply({ ...pair(), expires_at: new Date(Date.now() + 4500).toISOString() });
  reply(available("line"));
  reply(active("line", "接続先"));
  open();
  const button = await screen.findByRole("button", { name: "LINE をつなぐ" });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(0); });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(region("line").getByText("現在の投稿先 接続先")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
});

it("LINE の友だち追加を装った別のリンクを拒む", async () => {
  reply({ ...pair(), friend_url: "https://other.invalid/R/ti/p/%40example" });
  await expect(connectors.install(group, "line")).rejects.toThrow();
});

it("エラーごとに直す人と設定を案内する", () => {
  expect(connectorProblem("slack", "slack_redirect_mismatch")).toContain("Redirect URLs");
  expect(connectorProblem("discord", "discord_redirect_mismatch")).toContain("/connectors/discord/callback");
  expect(connectorProblem("discord", "discord_guild_missing")).toContain("Requires OAuth2 Code Grant");
  expect(connectorProblem("line", "line_monthly_limit")).toContain("月間通数");
  for (const name of providers) expect(connectorProblem(name, "forbidden")).toContain("owner");
});

it.each(["slack", "discord"] as const)("%s の戻りだけを履歴から消し、ログイン後も同じサービスで続ける", name => {
  const path = callbackPaths[name];
  window.history.replaceState(null, "", path + "?code=example&state=once&guild_id=999");
  expect(takeConnectorCallback()).toEqual({ provider: name, code: "example", state: "once", fromUrl: true });
  expect(window.location.search).toBe("");
  window.history.replaceState(null, "", "/?code=google");
  expect(takeConnectorCallback()).toBeNull();
  expect(window.location.search).toBe("?code=google");
  expect(pendingCallbackPath()).toBe(path);
  window.history.replaceState(null, "", path + "?code=google");
  expect(takeConnectorCallback()).toEqual({ provider: name, code: "example", state: "once", fromUrl: false });
  expect(window.location.search).toBe("?code=google");
});

it("Slack が戻り先の不一致で断ったら、直す場所を出し、残した code を消す", async () => {
  vi.resetModules();
  window.history.replaceState(null, "", "/slack/callback?code=example&state=once");
  const { ConnectorCallbackPage } = await import("../src/ConnectorCallbackPage");
  const api = await import("../src/api");
  vi.mocked(api.apiRequest).mockRejectedValueOnce(new api.ApiError(Response.json({ error: "slack_redirect_mismatch" }, { status: 502 }), "POST"));
  render(<MemoryRouter initialEntries={["/slack/callback"]}><ConnectorCallbackPage /></MemoryRouter>);
  expect(await screen.findByText(/Redirect URLs/)).toBeTruthy();
  expect(pendingCallbackPath()).toBeNull();
});

it.each(["slack", "discord"] as const)("%s の戻りを1回だけ完了し、応答のチームへ戻す", async name => {
  vi.resetModules();
  const path = callbackPaths[name];
  window.history.replaceState(null, "", path + "?code=example&state=once&guild_id=999");
  const { ConnectorCallbackPage, ResumeConnector } = await import("../src/ConnectorCallbackPage");
  const api = vi.mocked((await import("../src/api")).apiRequest);
  api.mockResolvedValueOnce(Response.json({ group_id: group }));
  expect(window.location.search).toBe("");
  render(<StrictMode><MemoryRouter initialEntries={[path]}><Routes>
    <Route path={path} element={<ConnectorCallbackPage />} />
    <Route path={`/t/${group}/connectors`} element={<ResumeConnector><p>接続したチーム</p></ResumeConnector>} />
  </Routes></MemoryRouter></StrictMode>);
  await waitFor(() => expect(screen.getByText("接続したチーム")).toBeTruthy());
  expect(api).toHaveBeenCalledExactlyOnceWith(`/v1/groups/connectors/${name}/complete`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "example", state: "once" }) });
});
