import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApiRequestError, apiRequest } from "../src/api";
import { TeamShell } from "../src/TeamShell";
import type { ListTeams } from "../src/teams";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const code = "ab".repeat(32);
const path = "/t/g/settings";
const linkPath = "/v1/groups/g/slack/link";
const title = "Slack のアカウントとつなぎますか？";
const teams = [{ id: "g", name: "チーム A", join_approval: "none" }, { id: "h", name: "チーム B", join_approval: "none" }] as const;
const changes = () => request.mock.calls.filter(([url]) => url.endsWith("/slack/link"));
const click = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));
const done = () => new Response(null, { status: 204 });

function open(fragment = "#slack-link=" + code, listTeams: ListTeams = () => Promise.resolve(teams)) {
  window.history.replaceState(null, "", path + "?view=team" + fragment);
  request.mockImplementation(url => url === linkPath ? Promise.resolve(done()) : Promise.reject(new ApiRequestError("GET", 404)));
  return render(<BrowserRouter>
    <TeamShell userId="me" listTeams={listTeams} onSignOut={() => Promise.resolve()} />
  </BrowserRouter>);
}

afterEach(() => {
  cleanup();
  request.mockReset();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("チームの取得中に URL からコードを外し、本人が確かめたときだけ連携・解除する", async () => {
  const save = vi.spyOn(Storage.prototype, "setItem");
  const length = window.history.length;
  let finish = () => {};
  const loading = new Promise<typeof teams>(resolve => { finish = () => resolve(teams); });
  open(undefined, () => loading);
  await waitFor(() => expect(window.location.hash).toBe(""));
  expect(window.location.pathname + window.location.search).toBe(path + "?view=team");
  expect(window.history.length).toBe(length);
  expect(JSON.stringify(window.history.state)).not.toContain(code);
  finish();
  await screen.findByText(title);
  expect(document.body.innerHTML).not.toContain(code);
  expect(save).not.toHaveBeenCalled();
  expect(changes()).toHaveLength(0);
  click("Slack とつなぐ");
  await screen.findByText(/Slack とつなぎました/);
  expect(changes()).toEqual([[linkPath, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
  }, "me"]]);
  expect(screen.queryByText(title)).toBeNull();
  click("Slack の本人連携を解除");
  expect(changes()).toHaveLength(1);
  click("解除する");
  await screen.findByText("Slack の本人連携を解除しました。");
  expect(changes()[1]).toEqual([linkPath, { method: "DELETE" }, "me"]);
  expect(screen.queryByRole("button", { name: "Slack の本人連携を解除" })).toBeNull();
  expect(document.body.innerHTML).not.toContain(code);
});

it.each([400, 409, 410])("無効・期限切れ・使用済みのときは古いリンクを再利用しない %s", async status => {
  open();
  await screen.findByText(title);
  request.mockRejectedValueOnce(new ApiRequestError("POST", status));
  click("Slack とつなぐ");
  await screen.findByText(/Slack でもう一度ボタンを押して/);
  expect(screen.queryByRole("button", { name: "Slack とつなぐ" })).toBeNull();
  expect(changes()).toHaveLength(1);
});

it.each(["short", code + "&slack-link=" + code, ""])("不正なリンクも消し、確認や送信を行わない", async value => {
  open("#slack-link=" + value);
  await screen.findByText(/Slack でもう一度ボタンを押して/);
  expect(window.location.hash).toBe("");
  expect(document.body.innerHTML).not.toContain(code);
  expect(screen.queryByText(title)).toBeNull();
  expect(changes()).toHaveLength(0);
});

it("連携をやめて別のチームへ移ってもコードを持ち越さない", async () => {
  open();
  const section = within(await screen.findByRole("region", { name: "Slack の本人連携" }));
  fireEvent.click(section.getByRole("button", { name: "やめる" }));
  expect(screen.queryByText(title)).toBeNull();
  for (const name of ["チーム B", "チーム A"]) {
    click("チームを切り替え");
    const item = screen.getByRole("menuitemradio", { name: new RegExp(name) });
    expect(item.getAttribute("href")).not.toContain(code);
    fireEvent.click(item);
    expect(screen.queryByText(title)).toBeNull();
  }
  expect(changes()).toHaveLength(0);
});

it("以前に連携した人は通常の設定からも本人連携だけを解除できる", async () => {
  open("");
  const section = within(await screen.findByRole("region", { name: "Slack の本人連携" }));
  expect(section.queryByText(/連携済み/)).toBeNull();
  click("Slack の本人連携を解除");
  click("解除する");
  await section.findByText(/解除しました/);
  expect(changes()).toEqual([[linkPath, { method: "DELETE" }, "me"]]);
});

it("204 以外を成功とせず、再試行中は連打できない", async () => {
  open();
  await screen.findByText(title);
  request.mockResolvedValueOnce(Response.json({}));
  click("Slack とつなぐ");
  await screen.findByText(/本人連携の変更を確認できませんでした/);
  expect(screen.queryByText(/Slack とつなぎました/)).toBeNull();
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Slack とつなぐ" });
  act(() => { button.click(); button.click(); });
  expect(button.disabled).toBe(true);
  await screen.findByText(/Slack とつなぎました/);
  expect(changes()).toHaveLength(2);
});

it("停止中のチームでは新しい連携は始めず、本人の解除は残す", async () => {
  open(undefined, () => Promise.resolve([{ ...teams[0], status: "stopped" }]));
  await screen.findByText(/停止中のチームでは Slack/);
  expect(screen.queryByText(title)).toBeNull();
  expect(screen.getByRole("button", { name: "Slack の本人連携を解除" })).toBeTruthy();
  expect(changes()).toHaveLength(0);
});

it("チームを取得中にログインした人が変われば、別人の確認画面を出さない", async () => {
  const view = open(undefined, () => new Promise(() => {}));
  await waitFor(() => expect(window.location.hash).toBe(""));
  view.rerender(<BrowserRouter>
    <TeamShell key="other" userId="other" listTeams={() => Promise.resolve(teams)} onSignOut={() => Promise.resolve()} />
  </BrowserRouter>);
  await screen.findByRole("region", { name: "Slack の本人連携" });
  expect(screen.queryByText(title)).toBeNull();
  expect(changes()).toHaveLength(0);
});
