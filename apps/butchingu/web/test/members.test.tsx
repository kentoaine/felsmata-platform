import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { TeamShell } from "../src/TeamShell";
import { apiRequest } from "../src/api";
import { listInvites } from "../src/members";
import type { GroupMember } from "../src/tasks";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const invitesPath = "/v1/groups/g/invites";
const invite = { id: "link", created_at: "2026-12-10T01:00:00Z", expires_at: "2026-12-17T01:00:00Z" };
const path = "/v1/groups/g/members";
const me: GroupMember = { user_id: "me", role: "owner", status: "active" };
const other: GroupMember = { user_id: "other", role: "member", status: "pending" };

function open(members: GroupMember[], invites: typeof invite[] = []) {
  const lists = { members, invites };
  const change = vi.fn<typeof apiRequest>(() => { throw new Error("想定外の変更"); });
  request.mockImplementation((url, init) => {
    if (init?.method && init.method !== "GET") return change(url, init);
    if (url === path) return Promise.resolve(Response.json({ members: lists.members }));
    if (url === invitesPath) return Promise.resolve(Response.json({ invites: lists.invites }));
    throw new Error("想定外のリクエスト");
  });
  render(<MemoryRouter initialEntries={["/t/g/members"]}><TeamShell userId="me" onSignOut={vi.fn()}
    listTeams={() => Promise.resolve([{ id: "g", name: "研究会", join_approval: "none" }])} /></MemoryRouter>);
  return (update: Partial<typeof lists> = {}, response = new Response(null, { status: 204 })) => {
    change.mockImplementationOnce(() => {
      Object.assign(lists, update);
      return Promise.resolve(response);
    });
  };
}
afterEach(() => { cleanup(); request.mockReset(); });

it("招待一覧の読み込みと重なっても owner はメンバーを承認し、取り外せる", async () => {
  const onChange = open([me, other]);
  const list = within(await screen.findByRole("list"));
  expect(list.getByText("あなた")).toBeTruthy();
  expect(list.getByText("メンバー other")).toBeTruthy();
  expect(list.getByText("承認待ち")).toBeTruthy();
  expect(list.getByText("メンバー other").closest("a")).toBeNull();
  expect(list.getByText("あなた").closest("a")?.getAttribute("href")).toBe("/t/g/members/me");
  onChange({ members: [me, { ...other, status: "active" }] });
  const inviteWhileApproving = listInvites("g");
  fireEvent.click(list.getByRole("button", { name: "承認" }));
  await waitFor(() => expect(screen.getAllByText("参加中")).toHaveLength(2));
  expect(await inviteWhileApproving).toEqual([]);
  onChange({ members: [me] });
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
  const onChange = open([me]);
  const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: "参加に承認を求める" });
  onChange();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(request).toHaveBeenCalledWith("/v1/groups/g/join-approval", expect.objectContaining({ method: "PATCH", body: '{"mode":"required"}' }));
  onChange({}, Response.json({ id: invite.id, url }));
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
  const onChange = open([me], [invite]);
  const revoke = await screen.findByRole("button", { name: "取り消す" });
  expect(Array.from(revoke.closest("li")?.querySelectorAll("time") ?? [], time => time.dateTime))
    .toEqual([invite.created_at, invite.expires_at]);
  onChange({ invites: [] });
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
  const onChange = open([me]);
  await screen.findByText("有効な招待リンクはありません。");
  onChange({ invites: [invite] }, Response.json({ id: invite.id, url: null }));
  fireEvent.click(screen.getByRole("button", { name: "招待リンクを作る" }));
  await screen.findByText("このサイトでは招待リンクを表示できません。");
  await screen.findByRole("button", { name: "取り消す" });
  expect(screen.queryByRole("textbox", { name: "招待リンク" })).toBeNull();
});
