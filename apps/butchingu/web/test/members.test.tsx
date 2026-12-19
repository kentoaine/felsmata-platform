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

// 応答は「方法 + パス」ごとに積む。画面は一覧と招待リンクを別々の時機に読むため、呼ばれた順の Once では取り違える。
// 各パスの最後の応答は、それ以降の同じ呼び出しにも返す。
type Reply = () => Response;
const routes = new Map<string, Reply[]>();
function reply(method: string, url: string, ...replies: Reply[]) {
  routes.set(`${method} ${url}`, [...(routes.get(`${method} ${url}`) ?? []), ...replies]);
}
const ok = (): Response => new Response(null, { status: 204 });
const body = (value: object): Reply => () => Response.json(value);

function open(members: GroupMember[], invites: typeof invite[] = []) {
  routes.clear();
  reply("GET", path, body({ members }));
  reply("GET", invitesPath, body({ invites }));
  request.mockImplementation((url, init) => {
    const queue = routes.get(`${init?.method ?? "GET"} ${url}`);
    const next = queue && (queue.length > 1 ? queue.shift() : queue[0]);
    return next ? Promise.resolve(next()) : Promise.reject(new Error(`想定外のリクエスト ${url}`));
  });
  render(<MemoryRouter initialEntries={["/t/g/members"]}><TeamShell userId="me" onSignOut={vi.fn()}
    listTeams={() => Promise.resolve([{ id: "g", name: "研究会", join_approval: "none" }])} /></MemoryRouter>);
}
afterEach(() => { cleanup(); request.mockReset(); });

it("owner は承認待ちのメンバーを承認し、取り外せる", async () => {
  open([me, other]);
  const list = within(await screen.findByRole("list"));
  expect(list.getByText("あなた")).toBeTruthy();
  expect(list.getByText("メンバー 2")).toBeTruthy();
  expect(list.getByText("承認待ち")).toBeTruthy();
  expect(list.getByText("メンバー 2").closest("a")).toBeNull();
  expect(list.getByText("あなた").closest("a")?.getAttribute("href")).toBe("/t/g/members/me");
  reply("POST", path + "/other/approve", ok);
  routes.set(`GET ${path}`, [body({ members: [me, { ...other, status: "active" }] })]);
  fireEvent.click(list.getByRole("button", { name: "承認" }));
  await waitFor(() => expect(screen.getAllByText("参加中")).toHaveLength(2));
  reply("DELETE", path + "/other", ok);
  routes.set(`GET ${path}`, [body({ members: [me] })]);
  fireEvent.click(screen.getByRole("button", { name: "外す" }));
  await waitFor(() => expect(screen.queryByText("メンバー 2")).toBeNull());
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
  reply("PATCH", "/v1/groups/g/join-approval", ok);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(request).toHaveBeenCalledWith("/v1/groups/g/join-approval", expect.objectContaining({ method: "PATCH", body: '{"mode":"required"}' }));
  reply("POST", invitesPath, body({ id: invite.id, url }));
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
  reply("DELETE", invitesPath + "/link", ok);
  routes.set(`GET ${invitesPath}`, [body({ invites: [] })]);
  fireEvent.click(revoke);
  await screen.findByText("有効な招待リンクはありません。");
  expect(request).toHaveBeenCalledWith(invitesPath + "/link", { method: "DELETE" });
  expect(screen.queryByRole("button", { name: "取り消す" })).toBeNull();
});

it("一般メンバーには一覧だけが見える", async () => {
  open([{ ...me, role: "member" }, { ...other, status: "active" }]);
  await screen.findByText("メンバー 2");
  expect(screen.queryByRole("button", { name: /招待リンク|承認|外す/ })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(request).not.toHaveBeenCalledWith(invitesPath);
});

it("発行したリンクの URL が null のときは案内を表示し、発行後の一覧を読み直す", async () => {
  open([me]);
  await screen.findByText("有効な招待リンクはありません。");
  reply("POST", invitesPath, body({ id: invite.id, url: null }));
  routes.set(`GET ${invitesPath}`, [body({ invites: [invite] })]);
  fireEvent.click(screen.getByRole("button", { name: "招待リンクを作る" }));
  await screen.findByText("このサイトでは招待リンクを表示できません。");
  await screen.findByRole("button", { name: "取り消す" });
  expect(screen.queryByRole("textbox", { name: "招待リンク" })).toBeNull();
});

const requirement = /招待された人は、iPhone の FELSMATA を同じアカウント（Google か Apple）で一度使ってから参加します。/;
it("owner には、招待した人に必要な条件を招待リンクの近くに出す。ひとりのときはそれも伝える", async () => {
  open([me]);
  const note = await screen.findByText(requirement);
  expect(note.textContent).toMatch(/^まだあなただけです。/);
  cleanup();
  open([me, { ...other, status: "active" }]);
  expect((await screen.findByText(requirement)).textContent).not.toMatch(/まだあなただけです/);
});

it("一般メンバーには条件の案内を出さない", async () => {
  open([{ ...me, role: "member" }, { ...other, status: "active" }]);
  await screen.findByText("メンバー 2");
  expect(screen.queryByText(requirement)).toBeNull();
});

it("本人が付けた表示名で出し、付けていない人は参加した順の番号で出す", async () => {
  open([
    { ...me, joined_at: "2026-12-01T00:00:00Z", display_name: null },
    { user_id: "b-id", role: "member", status: "active", joined_at: "2026-12-03T00:00:00Z", display_name: null },
    { user_id: "a-id", role: "member", status: "active", joined_at: "2026-12-02T00:00:00Z", display_name: "さくら" },
    { ...other, display_name: "もみじ" },
  ]);
  const list = within(await screen.findByRole("list"));
  await list.findByText("さくら");
  expect(list.getAllByRole("listitem").map(item => item.querySelector("a, span")?.textContent)).toEqual(["あなた", "メンバー 3", "さくら", "もみじ"]);
  expect(screen.queryByText(/b-id|a-id/)).toBeNull();
});
