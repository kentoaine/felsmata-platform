import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TeamShell } from "../src/TeamShell";
import { ApiError, apiRequest } from "../src/api";
import type { ListTeams } from "../src/teams";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
const id = "f487180d-70d7-4a43-8fea-2024a99f11da";
const existing = { id: "a", name: "既存チーム", join_approval: "none" as const };

async function openForm(name: string) {
  const uuid = vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
  const listTeams = vi.fn<ListTeams>().mockResolvedValueOnce([existing]).mockResolvedValue([existing, { id, name, join_approval: "none" as const }]);
  render(<MemoryRouter initialEntries={["/teams/new"]}>
    <TeamShell userId="user" listTeams={listTeams} onSignOut={vi.fn()} />
  </MemoryRouter>);
  const input = await screen.findByRole("textbox", { name: "グループ名" });
  expect(uuid).toHaveBeenCalledOnce();
  return { input, button: screen.getByRole("button", { name: "作成" }), listTeams, uuid };
}

afterEach(() => {
  cleanup();
  request.mockReset();
  vi.restoreAllMocks();
});

it.each(["組", "𠮷".repeat(40)])("グループ名 %s で作成し、一覧を読み直して新しいチームの今日を開く", async name => {
  request.mockResolvedValueOnce(Response.json({ id }, { status: 201 })).mockRejectedValue(new Error());
  const { input, button, listTeams, uuid } = await openForm(name);
  fireEvent.change(input, { target: { value: ` ${name} ` } });
  fireEvent.click(button);

  await screen.findByRole("heading", { level: 1, name: "今日" });
  expect(request).toHaveBeenNthCalledWith(1, "/v1/groups", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, name }),
  });
  expect(listTeams).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("link", { name: "今日", current: "page" }).getAttribute("href")).toBe(`/t/${id}/today`);
  expect(uuid).toHaveBeenCalledOnce();
});

it("空欄・空白だけ・41字の名前では送信しない", async () => {
  const { input, button } = await openForm("");
  for (const value of ["", "　 ", "あ".repeat(41)]) {
    fireEvent.change(input, { target: { value } });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
  }
  expect(request).not.toHaveBeenCalled();
});

it("作成に失敗しても、入力した名前と同じ ID で再送できる", async () => {
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json({ id }, { status: 201 }))
    .mockRejectedValue(new Error());
  const name = "開発";
  const { input, button, listTeams, uuid } = await openForm(name);
  fireEvent.change(input, { target: { value: name } });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe("作成できませんでした。もう一度お試しください。");
  expect(listTeams).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await screen.findByRole("heading", { level: 1, name: "今日" });
  const posts = request.mock.calls.filter(([, init]) => init?.method === "POST");
  const body = JSON.stringify({ id, name });
  expect(posts.map(([path, init]) => [path, init?.body])).toEqual([["/v1/groups", body], ["/v1/groups", body]]);
  expect(uuid).toHaveBeenCalledOnce();
});

it("作成後にメニューから開き直すと名前は空で、2回目は別の ID を送る", async () => {
  request.mockResolvedValueOnce(Response.json({ id }, { status: 201 })).mockRejectedValue(new Error());
  const { input, button, uuid } = await openForm("開発");
  fireEvent.change(input, { target: { value: "開発" } });
  fireEvent.click(button);
  await screen.findByRole("heading", { level: 1, name: "今日" });

  const secondId = "d9e793ee-6b1f-4d14-93a1-cf1596e7c996";
  uuid.mockReturnValueOnce(secondId);
  fireEvent.click(screen.getByRole("button", { name: "チームを切り替え" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "チームを作成" }));
  const nextInput = await screen.findByRole<HTMLInputElement>("textbox", { name: "グループ名" });
  expect(nextInput.value).toBe("");
  expect(nextInput.disabled).toBe(false);
  fireEvent.change(nextInput, { target: { value: "企画" } });
  fireEvent.click(screen.getByRole("button", { name: "作成" }));
  await screen.findByRole("alert");
  const posts = request.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts.map(([, init]) => init?.body)).toEqual([
    JSON.stringify({ id, name: "開発" }), JSON.stringify({ id: secondId, name: "企画" }),
  ]);
});

it("失敗後は名前が固定され、同じ ID と同じ名前で再送する", async () => {
  request.mockRejectedValue(new Error());
  const { input, button } = await openForm("開発");
  fireEvent.change(input, { target: { value: " 開発 " } });
  fireEvent.click(button);
  await screen.findByRole("alert");
  expect(input.hasAttribute("disabled")).toBe(true);
  expect(screen.getByDisplayValue("開発")).toBe(input);
  fireEvent.click(screen.getByRole("button", { name: "もう一度送る" }));
  await screen.findByRole("alert");
  const body = JSON.stringify({ id, name: "開発" });
  expect(request.mock.calls.map(([, init]) => init?.body)).toEqual([body, body]);
});

it.each([
  [429, "短時間に作りすぎました。1分ほど待ってからお試しください。"],
  [403, "このアカウントではチームを作成できません。"],
  [500, "作成できませんでした。もう一度お試しください。"],
] as const)("作成時の HTTP %i に対応する案内を表示する", async (status, message) => {
  request.mockRejectedValueOnce(new ApiError(new Response(null, { status })));
  const { input, button } = await openForm("開発");
  fireEvent.change(input, { target: { value: "開発" } });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe(message);
});
