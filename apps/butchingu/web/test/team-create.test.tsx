import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TeamShell } from "../src/TeamShell";
import { apiRequest } from "../src/api";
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

it.each(["組", "𠮷".repeat(40)])("グループ名 %s で作成し、一覧を読み直して新しいチームのタスクを開く", async name => {
  request.mockResolvedValueOnce(Response.json({ id }, { status: 201 })).mockRejectedValue(new Error());
  const { input, button, listTeams, uuid } = await openForm(name);
  fireEvent.change(input, { target: { value: ` ${name} ` } });
  fireEvent.click(button);

  await screen.findByRole("heading", { name: "タスク" });
  expect(request).toHaveBeenNthCalledWith(1, "/v1/groups", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, name }),
  });
  expect(listTeams).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("link", { name: "タスク", current: "page" }).getAttribute("href")).toBe(`/t/${id}/tasks`);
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
  expect((await screen.findByRole("alert")).textContent).toContain("もう一度");
  expect(listTeams).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await screen.findByRole("heading", { name: "タスク" });
  const posts = request.mock.calls.filter(([, init]) => init?.method === "POST");
  const body = JSON.stringify({ id, name });
  expect(posts.map(([path, init]) => [path, init?.body])).toEqual([["/v1/groups", body], ["/v1/groups", body]]);
  expect(uuid).toHaveBeenCalledOnce();
});
