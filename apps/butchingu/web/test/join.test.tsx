import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserRouter } from "react-router-dom";
import { AuthGate } from "../src/AuthGate";
import { TeamShell } from "../src/TeamShell";
import { ApiError, apiRequest } from "../src/api";
import { inviteStorageKey } from "../src/InviteEntry";
import type { ListTeams } from "../src/teams";

const sdk = vi.hoisted(() => ({
  signInWithOAuth: vi.fn().mockResolvedValue({ error: null }),
  onAuthStateChange: vi.fn<(listener: (event: string, session: { user: { id: string } } | null) => void) => unknown>()
    .mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
}));
vi.mock("../src/auth", async original => ({ ...await original<typeof import("../src/auth")>(), auth: sdk }));
vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const oldTeam = { id: "old", name: "既存", join_approval: "none" as const };
const newTeam = { id: "new", name: "参加先", join_approval: "none" as const };

function open(listTeams: ListTeams, signedIn = true) {
  const view = render(<BrowserRouter><AuthGate>{account => <TeamShell {...account} listTeams={listTeams} />}</AuthGate></BrowserRouter>);
  const listener = sdk.onAuthStateChange.mock.lastCall?.[0];
  if (!listener) throw new Error("セッションの購読が必要です");
  act(() => listener("INITIAL_SESSION", signedIn ? { user: { id: "me" } } : null));
  return view;
}
afterEach(() => {
  cleanup();
  request.mockReset();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

it("未ログインでフラグメントを消し、Google から戻って参加を選ぶと新しいチームのタスクを開く", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValueOnce([oldTeam]).mockResolvedValueOnce([oldTeam, newTeam]);
  history.replaceState(null, "", "/join#example");
  const first = open(listTeams, false);
  expect(location.hash).toBe("");
  expect(sessionStorage.getItem(inviteStorageKey)).toBe("example");
  fireEvent.click(screen.getByRole("button", { name: "Google でログイン" }));
  await waitFor(() => expect(sdk.signInWithOAuth).toHaveBeenCalledWith({
    provider: "google", options: { redirectTo: location.origin + "/join", queryParams: { prompt: "select_account" } },
  }));
  expect(listTeams).not.toHaveBeenCalled();
  first.unmount();
  history.replaceState(null, "", "/join?code=callback");
  let storedAtPreview: string | null | undefined;
  request.mockImplementationOnce(() => {
    storedAtPreview = sessionStorage.getItem(inviteStorageKey);
    return Promise.resolve(Response.json({ name: newTeam.name }));
  });
  open(listTeams);
  await screen.findByRole("heading", { name: "参加先 に参加します" });
  expect(storedAtPreview).toBeNull();
  expect(screen.getByText("参加すると、このチームのタスクが見えます。睡眠時間や心拍などの数値、通話の内容は見えません。")).toBeTruthy();
  expect(request.mock.calls).toEqual([["/v1/groups/invites/preview", expect.objectContaining({ method: "POST", body: '{"token":"example"}' })]]);
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  const join = await screen.findByRole("button", { name: "参加する" });
  request.mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValue(Response.json({}));
  fireEvent.click(join);
  await screen.findByRole("heading", { name: "タスク" });
  expect(location.pathname).toBe("/t/new/tasks");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  expect(request.mock.calls[1]).toEqual(["/v1/groups/invites/accept", expect.objectContaining({ method: "POST", body: '{"token":"example"}' })]);
  expect(listTeams).toHaveBeenCalledTimes(2);
});

it.each([
  ["app_required", "このアカウントでは FELSMATA アプリの利用が見つかりません。iPhone アプリと同じアカウント（Google か Apple）でログインしているか確かめてください。"],
  ["pending", "owner の承認を待っています。承認されたら、「共有範囲」でこのチームでの名前を付けられます。"],
  ["invite_expired", "招待リンクの期限が切れています。新しいリンクを依頼してください。"],
  ["invite_revoked", "招待リンクは取り消されました。新しいリンクを依頼してください。"],
  ["forbidden", "招待リンクが無効です。リンクを確認してください。"],
])("ログイン済みの参加結果 %s を表示する", async (status, message) => {
  request.mockResolvedValueOnce(Response.json({ name: newTeam.name }));
  if (status === "pending") request.mockResolvedValue(Response.json({ status }));
  else request.mockRejectedValue(new ApiError(Response.json({ error: status }, { status: 403 })));
  history.replaceState(null, "", "/join#example");
  open(() => Promise.resolve([]));
  fireEvent.click(await screen.findByRole("button", { name: "参加する" }));
  expect(await screen.findByText(message)).toBeTruthy();
  expect(location.hash).toBe("");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  if (status === "app_required") expect(screen.getByRole<HTMLButtonElement>("button", { name: "参加する" }).disabled).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
});

it("既に在籍していて参加先を特定できない場合は所属チームを選べる", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValue([oldTeam, newTeam]);
  request.mockResolvedValueOnce(Response.json({ name: newTeam.name }));
  request.mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValue(Response.json({}));
  history.replaceState(null, "", "/join#example");
  open(listTeams);
  fireEvent.click(await screen.findByRole("button", { name: "参加する" }));
  fireEvent.click(await screen.findByRole("link", { name: "参加先" }));
  await screen.findByRole("heading", { name: "タスク" });
  expect(location.pathname).toBe("/t/new/tasks");
});

it.each([
  ["invite_expired", "期限が切れています"], ["invite_revoked", "取り消されました"], ["forbidden", "無効です"],
])("招待の確認で %s のときは参加できず、保存したリンクを消す", async (code, message) => {
  request.mockRejectedValueOnce(new ApiError(Response.json({ error: code }, { status: 403 })));
  history.replaceState(null, "", "/join#example");
  open(() => Promise.resolve([]));
  await screen.findByText(new RegExp(message));
  expect(screen.queryByRole("button", { name: "参加する" })).toBeNull();
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
});

it("参加時の通信エラー後に同じリンクで再試行できる", async () => {
  request.mockResolvedValueOnce(Response.json({ name: newTeam.name })).mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({ status: "pending" }));
  history.replaceState(null, "", "/join#example");
  open(() => Promise.resolve([]));
  fireEvent.click(await screen.findByRole("button", { name: "参加する" }));
  await screen.findByText("参加できませんでした。もう一度お試しください。");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "参加する" }));
  await screen.findByText("owner の承認を待っています。承認されたら、「共有範囲」でこのチームでの名前を付けられます。");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
});

it("プレビューの通信失敗後も、保存領域を空にしたまま同じ画面で再試行できる", async () => {
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json({ name: newTeam.name }));
  history.replaceState(null, "", "/join#example");
  open(() => Promise.resolve([]));
  const retry = await screen.findByRole("button", { name: "再試行" });
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "参加先 に参加します" });
  expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
});

it("参加時に入れた名前は、参加できたチームにだけ本人の名前として保存する", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValueOnce([oldTeam]).mockResolvedValue([oldTeam, newTeam]);
  request.mockResolvedValueOnce(Response.json({ name: newTeam.name }))
    .mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValue(Response.json({}));
  history.replaceState(null, "", "/join#example");
  open(listTeams);
  const input = await screen.findByRole("textbox", { name: /このチームでの名前/ });
  fireEvent.change(input, { target: { value: "名".repeat(21) } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "参加する" }).disabled).toBe(true);
  fireEvent.change(input, { target: { value: " さくら " } });
  fireEvent.click(screen.getByRole("button", { name: "参加する" }));
  await screen.findByRole("heading", { name: "タスク" });
  expect(request.mock.calls[2]).toEqual(["/v1/groups/new/display-name", expect.objectContaining({
    method: "PUT", body: JSON.stringify({ display_name: "さくら" }),
  })]);
});

it("名前を保存できなかったときは参加したことと後で付けられることを伝え、チームへ進める", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValueOnce([oldTeam]).mockResolvedValue([oldTeam, newTeam]);
  request.mockResolvedValueOnce(Response.json({ name: newTeam.name }))
    .mockResolvedValueOnce(Response.json({ status: "active" })).mockRejectedValueOnce(new Error())
    .mockResolvedValue(Response.json({}));
  history.replaceState(null, "", "/join#example");
  open(listTeams);
  fireEvent.change(await screen.findByRole("textbox", { name: /このチームでの名前/ }), { target: { value: "さくら" } });
  fireEvent.click(screen.getByRole("button", { name: "参加する" }));
  await screen.findByText("参加しました。名前を保存できませんでした。「共有範囲」で付けられます。");
  fireEvent.click(screen.getByRole("link", { name: "参加先" }));
  await screen.findByRole("heading", { name: "タスク" });
});
