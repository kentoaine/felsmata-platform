import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { TeamShell } from "../src/TeamShell";
import { apiRequest } from "../src/api";
import type { GroupMember } from "../src/tasks";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const invitesPath = "/v1/groups/g/invites";
const invite = { id: "link", created_at: "2026-12-10T01:00:00Z", expires_at: "2026-12-17T01:00:00Z" };
const path = "/v1/groups/g/members";
const me: GroupMember = { user_id: "me", role: "owner", status: "active" };
const other: GroupMember = { user_id: "other", role: "member", status: "pending" };

function open(members: GroupMember[], invites: typeof invite[] = []) {
  request.mockImplementation((url) => {
    if (url === invitesPath) return Promise.resolve(Response.json({ invites }));
    throw new Error("想定外のリクエスト");
  }).mockResolvedValueOnce(Response.json({ members }));
  render(<MemoryRouter initialEntries={["/t/g/members"]}><TeamShell userId="me" onSignOut={vi.fn()}
    listTeams={() => Promise.resolve([{ id: "g", name: "研究会", join_approval: "none" }])} /></MemoryRouter>);
}
afterEach(() => { cleanup(); request.mockReset(); });

it("owner は承認待ちのメンバーを承認し、取り外せる", async () => {
  open([me, other]);
  const list = within(await screen.findByRole("list"));
  expect(list.getByText("あなた")).toBeTruthy();
  expect(list.getByText("メンバー other")).toBeTruthy();
  expect(list.getByText("承認待ち")).toBeTruthy();
  expect(list.getByText("メンバー other").closest("a")).toBeNull();
  expect(list.getByText("あなた").closest("a")?.getAttribute("href")).toBe("/t/g/members/me");
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ members: [me, { ...other, status: "active" }] }));
  fireEvent.click(list.getByRole("button", { name: "承認" }));
  await waitFor(() => expect(screen.getAllByText("参加中")).toHaveLength(2));
  request.mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ members: [me] }));
  fireEvent.click(screen.getByRole("button", { name: "外す" }));
  await waitFor(() => expect(screen.queryByText("メンバー other")).toBeNull());
  const memberCalls = () => request.mock.calls.filter(([url]) => url !== invitesPath);
  await waitFor(() => expect(memberCalls()).toHaveLength(5));
  expect(memberCalls()).toEqual([
    [path], [path + "/other/approve", { method: "POST" }], [path], [path + "/other", { method: "DELETE" }], [path],
  ]);
});

it("owner は承認設定を保存し、発行したリンクを閉じるまでコピーできる", async () => {
  const url = "https://web.example.invalid/join#example";
  const writeText = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  open([me]);
  const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: "参加に承認を求める" });
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(request).toHaveBeenCalledWith("/v1/groups/g/join-approval", expect.objectContaining({ method: "PATCH", body: '{"mode":"required"}' }));
  request.mockResolvedValueOnce(Response.json({ id: invite.id, url }));
  fireEvent.click(screen.getByRole("button", { name: "招待リンクを作る" }));
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "招待リンク" })).value).toBe(url);
  expect(request).toHaveBeenCalledWith("/v1/groups/g/invites", { method: "POST" });
  fireEvent.click(screen.getByRole("button", { name: "コピー" }));
  await screen.findByRole("button", { name: "コピーしました" });
  expect(writeText).toHaveBeenCalledWith(url);
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByDisplayValue(url)).toBeNull();
  expect(screen.getByRole("button", { name: "招待リンクを作る" })).toBeTruthy();
});

it("owner は発行済みのリンクを日時で確認し、選んだリンクを取り消せる", async () => {
  open([me], [invite]);
  const revoke = await screen.findByRole("button", { name: "取り消す" });
  expect(Array.from(revoke.closest("li")?.querySelectorAll("time") ?? [], time => time.dateTime))
    .toEqual([invite.created_at, invite.expires_at]);
  request.mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(Response.json({ invites: [] }));
  fireEvent.click(revoke);
  await screen.findByText("有効な招待リンクはありません。");
  expect(request).toHaveBeenCalledWith(invitesPath + "/link", { method: "DELETE" });
  expect(screen.queryByRole("button", { name: "取り消す" })).toBeNull();
});

it("一般メンバーには一覧だけが見える", async () => {
  open([{ ...me, role: "member" }, { ...other, status: "active" }]);
  await screen.findByText("メンバー other");
  expect(screen.queryByRole("button", { name: /招待リンク|承認|外す/ })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(request).not.toHaveBeenCalledWith(invitesPath);
});

it("発行したリンクの URL が null のときは案内を表示し、発行後の一覧を読み直す", async () => {
  open([me]);
  await screen.findByText("有効な招待リンクはありません。");
  request.mockResolvedValueOnce(Response.json({ id: invite.id, url: null }))
    .mockResolvedValueOnce(Response.json({ invites: [invite] }));
  fireEvent.click(screen.getByRole("button", { name: "招待リンクを作る" }));
  await screen.findByText("このサイトでは招待リンクを表示できません。");
  await screen.findByRole("button", { name: "取り消す" });
  expect(screen.queryByRole("textbox", { name: "招待リンク" })).toBeNull();
});
