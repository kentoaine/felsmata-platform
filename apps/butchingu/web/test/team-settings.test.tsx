import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, apiRequest } from "../src/api";
import { fallbackTypeId, teamSettingsRepository, type TeamSettingsRepository } from "../src/teamSettings";
import { TeamSettingsPage } from "../src/TeamSettingsPage";
import type { Team } from "../src/teams";

vi.mock("../src/api", { spy: true });
afterEach(() => {
  cleanup();
  vi.mocked(apiRequest).mockReset();
});
const team: Team = { id: "g", name: "企画チーム", join_approval: "none" };
const types = [{ id: "t1", name: "宿題", color: "blue" }, { id: fallbackTypeId, name: "その他", color: "text-2" }];
function repository(owner = true, overrides: Partial<TeamSettingsRepository> = {}) {
  return {
    load: vi.fn<TeamSettingsRepository["load"]>(() => Promise.resolve({ owner, types })),
    rename: vi.fn<TeamSettingsRepository["rename"]>(() => Promise.resolve()),
    leave: vi.fn<TeamSettingsRepository["leave"]>(() => Promise.resolve()),
    addType: vi.fn<TeamSettingsRepository["addType"]>(() => Promise.resolve()),
    renameType: vi.fn<TeamSettingsRepository["renameType"]>(() => Promise.resolve()),
    removeType: vi.fn<TeamSettingsRepository["removeType"]>(() => Promise.resolve()),
    ...overrides,
  };
}
function open(services: TeamSettingsRepository, current: Team = team) {
  const onRenamed = vi.fn(), onLeft = vi.fn();
  render(<TeamSettingsPage team={current} userId="me" repository={services} onRenamed={onRenamed} onLeft={onLeft} />);
  return { onRenamed, onLeft };
}

it("作成者はチームの名前を40字以内で変えられる", async () => {
  const services = repository();
  const { onRenamed } = open(services);
  const input = await screen.findByLabelText("チームの名前");
  const save = within(screen.getByRole("region", { name: "名前" })).getByRole("button", { name: "保存" });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "あ".repeat(41) } });
  expect(screen.getByRole("alert").textContent).toContain("40字以内");
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: " 新しい企画 " } });
  fireEvent.click(save);
  await screen.findByText("名前を変えました。");
  expect(services.rename).toHaveBeenCalledWith("g", "新しい企画");
  expect(onRenamed).toHaveBeenCalledWith("新しい企画");
});

it("作業の種類を追加・改名・削除でき、「その他」は変えられない", async () => {
  const services = repository();
  open(services);
  const list = within(await screen.findByRole("list"));
  const fallback = list.getByText("その他").closest("li");
  expect(fallback && within(fallback).queryByRole("button")).toBeNull();
  fireEvent.change(screen.getByLabelText("新しい種類"), { target: { value: "調査" } });
  fireEvent.click(screen.getByRole("button", { name: "追加" }));
  await screen.findByText("種類を追加しました。");
  expect(services.addType).toHaveBeenCalledWith("g", "調査", "action");
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("新しい種類").value).toBe(""));
  fireEvent.click(await screen.findByRole("button", { name: "名前を変える" }));
  fireEvent.change(screen.getByLabelText("「宿題」の新しい名前"), { target: { value: "課題" } });
  fireEvent.click(within(screen.getByRole("region", { name: "作業の種類" })).getByRole("button", { name: "保存" }));
  await screen.findByText("種類の名前を変えました。");
  expect(services.renameType).toHaveBeenCalledWith("g", "t1", "課題");
  fireEvent.click(await screen.findByRole("button", { name: "削除" }));
  expect(screen.getByRole("group", { name: "「宿題」の削除の確認" }).textContent).toContain("「その他」になります");
  expect(services.removeType).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "削除する" }));
  await screen.findByText("種類を削除しました。");
  expect(services.removeType).toHaveBeenCalledWith("g", "t1");
  await waitFor(() => expect(services.load).toHaveBeenCalledTimes(4));
});

it("同じ名前の種類は理由を伝える", async () => {
  open(repository(true, { addType: () => Promise.reject(new ApiError(Response.json({ error: "conflict" }, { status: 409 }), "POST")) }));
  fireEvent.change(await screen.findByLabelText("新しい種類"), { target: { value: "宿題" } });
  fireEvent.click(screen.getByRole("button", { name: "追加" }));
  expect((await screen.findByRole("alert")).textContent).toBe("同じ名前の種類があります。");
});

it("メンバーは名前と種類を読むだけで、確認を挟んで退出できる", async () => {
  const services = repository(false);
  const { onLeft } = open(services);
  expect(await screen.findByText("名前は作成者が変えられます。")).toBeTruthy();
  expect(screen.queryByLabelText("チームの名前")).toBeNull();
  expect(screen.queryByRole("button", { name: "名前を変える" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "このチームから退出" }));
  expect(screen.getByRole("group", { name: "退出の確認" }).textContent).toContain("もう一度招待が必要");
  expect(services.leave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "退出する" }));
  await waitFor(() => expect(onLeft).toHaveBeenCalledOnce());
  expect(services.leave).toHaveBeenCalledWith("g");
});

it("最後の作成者の退出は理由を伝えて留まる", async () => {
  const forbidden = new ApiError(Response.json({ error: "forbidden" }, { status: 403 }), "POST");
  const { onLeft } = open(repository(true, { leave: () => Promise.reject(forbidden) }));
  fireEvent.click(await screen.findByRole("button", { name: "このチームから退出" }));
  fireEvent.click(screen.getByRole("button", { name: "退出する" }));
  expect((await screen.findByRole("alert")).textContent).toBe("ほかに作成者がいないため、退出できません。");
  expect(onLeft).not.toHaveBeenCalled();
});

it("読み込みに失敗したら再試行できる", async () => {
  const load = vi.fn<TeamSettingsRepository["load"]>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ owner: false, types });
  open(repository(false, { load }));
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  expect(await screen.findByText("宿題")).toBeTruthy();
});

it("API の経路と本文を合わせる", async () => {
  vi.mocked(apiRequest).mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
  await teamSettingsRepository.rename("g", "新名");
  await teamSettingsRepository.leave("g");
  await teamSettingsRepository.addType("g", "調査", "blue");
  await teamSettingsRepository.renameType("g", "t 1", "課題");
  await teamSettingsRepository.removeType("g", "t1");
  expect(vi.mocked(apiRequest).mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    ["/v1/groups/g", "PATCH", JSON.stringify({ name: "新名" })],
    ["/v1/groups/g/leave", "POST", undefined],
    ["/v1/groups/g/task-types", "POST", JSON.stringify({ name: "調査", color_token: "blue" })],
    ["/v1/groups/g/task-types/t%201", "PATCH", JSON.stringify({ name: "課題" })],
    ["/v1/groups/g/task-types/t1", "DELETE", undefined],
  ]);
});
