import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserRouter } from "react-router-dom";
import { AuthGate } from "../src/AuthGate";
import { TeamShell } from "../src/TeamShell";
import { ApiError, apiRequest } from "../src/api";
import { InviteEntry, inviteStorageKey } from "../src/InviteEntry";
import type { ListTeams } from "../src/teams";

const sdk = vi.hoisted(() => ({
  signInWithOAuth: vi.fn().mockResolvedValue({ error: null }),
  onAuthStateChange: vi.fn<(listener: (event: string, session: { user: { id: string } } | null) => void) => unknown>()
    .mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
}));
vi.mock("../src/auth", () => ({ auth: sdk }));
vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const oldTeam = { id: "old", name: "既存", join_approval: "none" as const };
const newTeam = { id: "new", name: "参加先", join_approval: "none" as const };

function open(listTeams: ListTeams, signedIn = true) {
  const view = render(<BrowserRouter><InviteEntry><AuthGate>{account => <TeamShell {...account} listTeams={listTeams} />}</AuthGate></InviteEntry></BrowserRouter>);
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
  open(listTeams);
  const join = await screen.findByRole("button", { name: "参加する" });
  expect(request).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  request.mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValue(Response.json({}));
  fireEvent.click(join);
  await screen.findByRole("heading", { name: "タスク" });
  expect(location.pathname).toBe("/t/new/tasks");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  expect(request.mock.calls[0]).toEqual(["/v1/groups/invites/accept", expect.objectContaining({ method: "POST", body: '{"token":"example"}' })]);
  expect(listTeams).toHaveBeenCalledTimes(2);
});

it.each([
  ["pending", "owner の承認を待っています。"],
  ["invite_expired", "招待リンクの期限が切れています。新しいリンクを依頼してください。"],
  ["invite_revoked", "招待リンクは取り消されました。新しいリンクを依頼してください。"],
  ["forbidden", "招待リンクが無効です。リンクを確認してください。"],
])("ログイン済みの参加結果 %s を表示する", async (status, message) => {
  if (status === "pending") request.mockResolvedValue(Response.json({ status }));
  else request.mockRejectedValue(new ApiError(Response.json({ error: status }, { status: 403 })));
  history.replaceState(null, "", "/join#example");
  open(() => Promise.resolve([]));
  fireEvent.click(await screen.findByRole("button", { name: "参加する" }));
  expect(await screen.findByText(message)).toBeTruthy();
  expect(location.hash).toBe("");
  expect(sessionStorage.getItem(inviteStorageKey)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it("既に在籍していて参加先を特定できない場合は所属チームを選べる", async () => {
  const listTeams = vi.fn<ListTeams>().mockResolvedValue([oldTeam, newTeam]);
  request.mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValue(Response.json({}));
  history.replaceState(null, "", "/join#example");
  open(listTeams);
  fireEvent.click(await screen.findByRole("button", { name: "参加する" }));
  fireEvent.click(await screen.findByRole("link", { name: "参加先" }));
  await screen.findByRole("heading", { name: "タスク" });
  expect(location.pathname).toBe("/t/new/tasks");
});
