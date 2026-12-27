import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, ApiRequestError, apiRequest } from "../../src/api";
import { SlackLinkSettings } from "../../src/connectors/SlackLinkSettings";
import { TeamShell } from "../../src/TeamShell";

vi.mock("../../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const path = "/t/g/settings";
const linkPath = "/v1/groups/g/slack/link";
const team = { id: "g", name: "チーム A", join_approval: "none" } as const;
const other = { ...team, id: "h", name: "チーム B" };
const listTeams = () => Promise.resolve([team, other]);
const issued = { code: "SAMPLE-1", expires_at: "2026-12-26T09:10:00+09:00" };
const write = vi.fn<(text: string) => Promise<void>>();
const issue = "連携コードを出す", check = "連携を確かめる", remove = "Slack の本人連携を解除";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const linked = (value: boolean) => Response.json({ linked: value });
const conflict = (error: string) => new ApiError(Response.json({ error }, { status: 409 }), "POST");
const changes = () => request.mock.calls.filter(([url]) => url.endsWith("/slack/link"));
const settings = (userId = "me") => <BrowserRouter>
  <TeamShell userId={userId} listTeams={listTeams} onSignOut={() => Promise.resolve()} />
</BrowserRouter>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T09:00:00+09:00"));
  vi.stubGlobal("navigator", { clipboard: { writeText: write } });
  window.history.replaceState(null, "", path);
});
afterEach(() => {
  cleanup();
  request.mockReset();
  write.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

it("設定で本人が発行し、Slack 用のコマンドをコピーして連携を確かめ、確認後に解除する", async () => {
  const save = vi.spyOn(Storage.prototype, "setItem");
  let connected = false;
  request.mockImplementation((url, init) => {
    if (url !== linkPath) return Promise.reject(new ApiRequestError("GET", 404));
    if (init?.method === "POST") return Promise.resolve(Response.json(issued));
    if (init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(linked(connected));
  });
  render(settings());
  await screen.findByRole("button", { name: issue });
  const panel = within(screen.getByRole("region", { name: "Slack の本人連携" }));
  expect(changes()).toEqual([[linkPath, { cache: "no-store" }, "me"]]);
  expect(panel.queryByRole("button", { name: remove })).toBeNull();
  click(issue);
  await panel.findByText(issued.code);
  expect(panel.getByText(/10分間有効/)).toBeTruthy();
  expect(panel.queryByText("まだ連携されていません。")).toBeNull();
  expect(changes()[1]).toEqual([linkPath, { method: "POST" }, "me"]);
  expect(write).not.toHaveBeenCalled();
  click("コマンドをコピー");
  await panel.findByText("コピーしました。");
  expect(write).toHaveBeenCalledExactlyOnceWith("/butchingu link " + issued.code);
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(path);
  expect(JSON.stringify(window.history.state)).not.toContain(issued.code);
  expect(save).not.toHaveBeenCalled();
  click(check);
  await panel.findByText("まだ連携されていません。");
  expect(panel.getByText(issued.code)).toBeTruthy();
  connected = true;
  click(check);
  await panel.findByText("Slack とつながっています");
  expect(document.body.innerHTML).not.toContain(issued.code);
  click(remove);
  click("やめる");
  expect(changes().map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "POST", "GET", "GET"]);
  click(remove);
  click("解除する");
  await panel.findByText("Slack の本人連携を解除しました。");
  expect(changes()[4]).toEqual([linkPath, { method: "DELETE" }, "me"]);
  expect(panel.getByRole("button", { name: issue })).toBeTruthy();
  expect(panel.queryByRole("button", { name: remove })).toBeNull();
});

it.each([404, 500])("連携を確認できないときは発行も解除もせず、再確認できる %s", async status => {
  request.mockRejectedValueOnce(new ApiRequestError("GET", status)).mockResolvedValueOnce(linked(true));
  render(<SlackLinkSettings team={team} userId="me" />);
  await screen.findByText("いまは確認できません。");
  expect(screen.queryByRole("button", { name: issue })).toBeNull();
  expect(screen.queryByRole("button", { name: remove })).toBeNull();
  click(check);
  await screen.findByText("Slack とつながっています");
  expect(changes()).toHaveLength(2);
});

it("連携済みの人にコードを出さず、解除の応答が 204 でなければ再試行を案内する", async () => {
  request.mockResolvedValueOnce(linked(true)).mockResolvedValueOnce(new Response());
  render(<SlackLinkSettings team={{ ...team, status: "stopped" }} userId="me" />);
  await screen.findByText("Slack とつながっています");
  expect(screen.queryByRole("button", { name: issue })).toBeNull();
  click(remove);
  click("解除する");
  await screen.findByText(/解除できませんでした/);
  expect(screen.getByRole("button", { name: "解除する" })).toBeTruthy();
});

it("停止中のチームでは新しい連携コードを発行できない", async () => {
  request.mockResolvedValueOnce(linked(false));
  render(<SlackLinkSettings team={{ ...team, status: "stopped" }} userId="me" />);
  await screen.findByText(/停止中のチーム/);
  expect(screen.queryByRole("button", { name: issue })).toBeNull();
});

it("他の画面で先に連携したときは状態を取り直す", async () => {
  request.mockResolvedValueOnce(linked(false)).mockRejectedValueOnce(conflict("slack_already_linked")).mockResolvedValueOnce(linked(true));
  render(<SlackLinkSettings team={team} userId="me" />);
  fireEvent.click(await screen.findByRole("button", { name: issue }));
  await screen.findByText("Slack とつながっています");
  expect(changes().map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "POST", "GET"]);
});

it("連携済みとの競合後に再確認に失敗した場合は発行を勧めない", async () => {
  request.mockResolvedValueOnce(linked(false)).mockRejectedValueOnce(conflict("slack_already_linked")).mockRejectedValueOnce(new Error());
  render(<SlackLinkSettings team={team} userId="me" />);
  fireEvent.click(await screen.findByRole("button", { name: issue }));
  await screen.findByText("いまは確認できません。");
  expect(screen.queryByRole("button", { name: issue })).toBeNull();
  expect(screen.getByRole("button", { name: check })).toBeTruthy();
});

it("投稿先が無効なら接続の確認を案内し、連携済みにしない", async () => {
  request.mockResolvedValueOnce(linked(false)).mockRejectedValueOnce(conflict("slack_not_connected"));
  render(<SlackLinkSettings team={team} userId="me" />);
  fireEvent.click(await screen.findByRole("button", { name: issue }));
  await screen.findByText(/投稿先の接続を確認/);
  expect(screen.queryByRole("button", { name: remove })).toBeNull();
});

it("コピーや再確認に失敗しても有効なコードを残し、期限が来たら消して出し直せる", async () => {
  vi.useFakeTimers();
  const press = (name: string) => act(async () => { click(name); await vi.advanceTimersByTimeAsync(0); });
  vi.setSystemTime(new Date("2026-12-26T09:09:59+09:00"));
  write.mockRejectedValueOnce(new Error());
  const next = { code: "SAMPLE-2", expires_at: "2026-12-26T00:20:00Z" };
  request.mockResolvedValueOnce(linked(false)).mockResolvedValueOnce(Response.json(issued))
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json(next));
  render(<SlackLinkSettings team={team} userId="me" />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await press(issue);
  await press("コマンドをコピー");
  expect(screen.getByText(/コピーできません/)).toBeTruthy();
  await press(check);
  expect(screen.getByText("いまは確認できません。")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(999); });
  expect(screen.getByText(issued.code)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.queryByText(issued.code)).toBeNull();
  expect(screen.getByText(/有効期限が切れました/)).toBeTruthy();
  await press("連携コードを出し直す");
  expect(screen.getByText(next.code)).toBeTruthy();
  expect(screen.queryByText(/コピーできません/)).toBeNull();
});

it("発行中の連打を防ぎ、遅れて届いた期限切れコードを表示しない", async () => {
  let finish = () => {};
  const sending = new Promise<Response>(resolve => { finish = () => resolve(Response.json(issued)); });
  request.mockResolvedValueOnce(linked(false)).mockReturnValueOnce(sending);
  render(<SlackLinkSettings team={team} userId="me" />);
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: issue });
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  vi.setSystemTime(new Date(issued.expires_at));
  finish();
  await screen.findByText(/有効期限が切れました/);
  expect(document.body.innerHTML).not.toContain(issued.code);
  expect(changes()).toHaveLength(2);
});

it("不正な状態と発行内容を画面に出さない", async () => {
  request.mockResolvedValueOnce(Response.json({ linked: "false" })).mockResolvedValueOnce(linked(false))
    .mockResolvedValueOnce(Response.json({ ...issued, code: issued.code + "\nother" }))
    .mockResolvedValueOnce(Response.json({ ...issued, expires_at: "unknown" }));
  render(<SlackLinkSettings team={team} userId="me" />);
  await screen.findByText("いまは確認できません。");
  click(check);
  await screen.findByRole("button", { name: issue });
  for (let count = 0; count < 2; count++) {
    click(issue);
    await screen.findByText(/発行できませんでした/);
    expect(document.body.innerHTML).not.toContain(issued.code);
  }
});

it("アカウントやチームを切り替えたら古いコードを再表示しない", async () => {
  request.mockImplementation((url, init) => url.endsWith("/slack/link") ? Promise.resolve(
    init?.method === "POST" ? Response.json(issued) : linked(false),
  ) : Promise.reject(new ApiRequestError("GET", 404)));
  const view = render(settings());
  fireEvent.click(await screen.findByRole("button", { name: issue }));
  await screen.findByText(issued.code);
  view.rerender(settings("other"));
  await waitFor(() => expect(changes().at(-1)?.[2]).toBe("other"));
  expect(document.body.innerHTML).not.toContain(issued.code);
  fireEvent.click(await screen.findByRole("button", { name: issue }));
  await screen.findByText(issued.code);
  window.history.pushState(null, "", "/t/h/settings");
  fireEvent(window, new PopStateEvent("popstate"));
  await waitFor(() => expect(changes().at(-1)?.[0]).toBe("/v1/groups/h/slack/link"));
  expect(document.body.innerHTML).not.toContain(issued.code);
});
