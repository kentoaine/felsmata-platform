import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { MuripoConsentPage } from "../src/MuripoConsent";
import { SettingsPage, SharePage, type NameApi, type ShareApi } from "../src/SettingsPage";
import { currentPolicyVersion } from "../src/sharePolicy";

afterEach(cleanup);

const team = { id: "g", name: "研究会", join_approval: "none" as const };
const other = { id: "h", name: "ゼミ", join_approval: "none" as const };
const hidden = { scope: "hidden" as const, policy_version: null, confirmed_at: null, consent_current: true };

function api(overrides: Partial<ShareApi> = {}): ShareApi {
  return {
    getShare: vi.fn(() => Promise.resolve(hidden)),
    saveShare: vi.fn(() => Promise.resolve()),
    listShares: vi.fn(() => Promise.resolve([{ group_id: "g", scope: "hidden" as const, consent_current: true },
      { group_id: "h", scope: "overall" as const, consent_current: true }])),
    hideAllShares: vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))),
    ...overrides,
  };
}
function nameApi(current: string | null = null) {
  return { load: vi.fn<NameApi["load"]>(() => Promise.resolve(current)), save: vi.fn<NameApi["save"]>(() => Promise.resolve()) };
}
const open = (services: ShareApi, names: NameApi = nameApi()) =>
  render(<SharePage team={team} teams={[team, other]} userId="me" api={services} names={names} />);
const consents = () => ({
  consents: vi.fn(() => Promise.resolve({ judge: true, generate: true })),
  setConsent: vi.fn(() => Promise.resolve({ judge: true, generate: false })),
});
const conflict = (error: string) => new ApiError(Response.json({ error }, { status: 409 }), "PATCH");

it("段階だけを選ぶには同意が要り、同意すると版つきで保存する。軸の選択肢は出さない", async () => {
  const services = api();
  open(services);
  const save = await screen.findByRole("button", { name: "保存" });
  expect(screen.queryByText("軸の段階も")).toBeNull();
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /総合の段階だけ/ }));
  expect(screen.getByText(/今日の余裕の目安の段階/)).toBeTruthy();
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "上の内容に同意します" }));
  fireEvent.click(save);
  await screen.findByText("保存しました");
  expect(services.saveShare).toHaveBeenCalledWith("g", { scope: "overall", policyVersion: currentPolicyVersion });
  expect(screen.getByText("ゼミ").parentElement?.textContent).toContain("総合の段階だけ");
});

it("共有を非公開に戻すときは同意を求めない", async () => {
  const services = api({ getShare: vi.fn(() => Promise.resolve({ scope: "overall" as const, policy_version: currentPolicyVersion, confirmed_at: "2026-12-11T00:00:00Z", consent_current: true })) });
  open(services);
  fireEvent.click(await screen.findByRole("radio", { name: /非公開/ }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(services.saveShare).toHaveBeenCalledWith("g", "hidden"));
});

it("同意が古いときは再同意を求める", async () => {
  open(api({ getShare: () => Promise.resolve({ scope: "overall", policy_version: "old", confirmed_at: "2026-12-10T00:00:00Z", consent_current: false }) }));
  expect(await screen.findByText(/もう一度同意してください/)).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "上の内容に同意します" })).toBeTruthy();
});

it("同意の版がまだ承認されていないときは、共有を始められないことと非公開のままであることを伝える", async () => {
  open(api({ saveShare: () => Promise.reject(conflict("consent_version_not_approved")) }));
  fireEvent.click(await screen.findByRole("radio", { name: /総合の段階だけ/ }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  const alert = (await screen.findByRole("alert")).textContent;
  expect(alert).toContain("まだ承認されていないため、いまは共有を始められません");
  expect(alert).toContain("見えないまま");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /非公開/ }).checked).toBe(true);
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("版が許さない範囲は理由を出す", async () => {
  open(api({ saveShare: () => Promise.reject(conflict("share_scope_not_allowed")) }));
  fireEvent.click(await screen.findByRole("radio", { name: /総合の段階だけ/ }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect((await screen.findByRole("alert")).textContent).toContain("選べません");
});

it("すべて非公開にするには確認を挟み、実行後に範囲を読み直す", async () => {
  const services = api();
  open(services);
  fireEvent.click(await screen.findByRole("button", { name: /すべて非公開にする/ }));
  expect(services.hideAllShares).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "非公開にする" }));
  await screen.findByText("すべてのチームを非公開にしました。");
  expect(services.hideAllShares).toHaveBeenCalledOnce();
  await waitFor(() => expect(services.getShare).toHaveBeenCalledTimes(2));
});

it("設定にはアカウントと本人の段階と点数を出し、記録が無い日は更新待ちと出す", async () => {
  const onSignOut = vi.fn(() => Promise.resolve());
  const load = vi.fn(() => Promise.resolve({ day: "2026-12-11", level: "steady" as const, score: 72, updatedAt: "2026-12-11T01:00:00Z" }));
  const view = render(<SettingsPage email="member@example.invalid" onSignOut={onSignOut} load={load} />);
  expect(screen.getByRole("heading", { level: 1, name: "設定" })).toBeTruthy();
  expect(await screen.findByText("member@example.invalid")).toBeTruthy();
  expect((await screen.findByText(/72点/)).textContent).toContain("いつもどおり");
  expect(screen.queryByText("このチームに見えるもの")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  expect(onSignOut).toHaveBeenCalledOnce();
  view.unmount();
  render(<SettingsPage onSignOut={onSignOut} load={() => Promise.resolve(null)} />);
  expect(await screen.findByText("更新待ち")).toBeTruthy();
});

it("無理ぽの送信先と範囲を読み返し、下書きだけを取り消せる", async () => {
  const muripo = consents();
  render(<MuripoConsentPage api={muripo} />);
  expect(screen.getByRole("heading", { level: 1, name: "無理ぽAI" })).toBeTruthy();
  const judge = within(await screen.findByRole("region", { name: "Jev" }));
  const generate = within(screen.getByRole("region", { name: "Sarashina" }));
  expect(judge.getByText(/過去7日間の総合の段階/)).toBeTruthy();
  expect(generate.getByText(/文面の種類と調子だけ/)).toBeTruthy();
  expect(screen.getByText(/氏名・メール・会議名・自由記述・点数・実測値/)).toBeTruthy();
  fireEvent.click(generate.getByRole("button", { name: /取り消す/ }));
  await screen.findByText("Sarashina への同意を取り消しました。");
  expect(muripo.setConsent).toHaveBeenCalledExactlyOnceWith("generate", false);
  expect(generate.getByText("未同意")).toBeTruthy();
  expect(generate.queryByRole("button")).toBeNull();
  expect(judge.getByText("同意済み")).toBeTruthy();
});

it("同意の取得に失敗したら再試行でき、取り消しの失敗は同意済みのまま伝える", async () => {
  const muripo = {
    consents: vi.fn<ReturnType<typeof consents>["consents"]>().mockRejectedValueOnce(new Error())
      .mockResolvedValue({ judge: true, generate: false }),
    setConsent: vi.fn(() => Promise.reject(new Error())),
  };
  render(<MuripoConsentPage api={muripo} />);
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  fireEvent.click(await screen.findByRole("button", { name: "Jev への同意を取り消す" }));
  await screen.findByText(/取り消せませんでした/);
  expect(muripo.setConsent).toHaveBeenCalledExactlyOnceWith("judge", false);
  expect(screen.getByText("同意済み")).toBeTruthy();
});

it("同意が切れたほかのチームは共有中と出さない", async () => {
  open(api({ listShares: () => Promise.resolve([{ group_id: "h", scope: "overall" as const, consent_current: false }]) }));
  expect((await screen.findByText("ゼミ")).parentElement?.textContent).toContain("もう一度同意が必要");
});

it("保存に失敗したあと選び直すと失敗の文と同意のチェックを消す", async () => {
  open(api({ saveShare: () => Promise.reject(new Error()) }));
  fireEvent.click(await screen.findByRole("radio", { name: /総合の段階だけ/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "上の内容に同意します" }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await screen.findByText(/保存できませんでした/);
  fireEvent.click(screen.getByRole("radio", { name: /非公開/ }));
  expect(screen.queryByText(/保存できませんでした/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /総合の段階だけ/ }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "上の内容に同意します" }).checked).toBe(false);
});

it("共有中は見えないものと同意した内容を読み返せる", async () => {
  open(api({ getShare: () => Promise.resolve({ scope: "overall" as const, policy_version: currentPolicyVersion, confirmed_at: "2026-12-11T00:00:00Z", consent_current: true }) }));
  expect(await screen.findByText(/見えないもの/)).toBeTruthy();
  expect(screen.getByText("同意した内容")).toBeTruthy();
  expect(screen.getByText(/今日の余裕の目安の段階/)).toBeTruthy();
});

it("このチームでの名前は本人が入力したものだけを保存し、空にすると消す", async () => {
  const names = nameApi("さくら");
  open(api(), names);
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: /名前/ });
  expect(input.value).toBe("さくら");
  expect(names.load).toHaveBeenCalledWith("g", "me");
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "名前を保存" });
  expect(save.disabled).toBe(true);
  fireEvent.change(input, { target: { value: "名".repeat(21) } });
  expect(save.disabled).toBe(true);
  expect(screen.getByText("20字以内で入力してください。")).toBeTruthy();
  fireEvent.change(input, { target: { value: "  もみじ " } });
  fireEvent.click(save);
  await screen.findByText("保存しました");
  expect(input.value).toBe("もみじ");
  fireEvent.change(input, { target: { value: " " } });
  fireEvent.click(save);
  await waitFor(() => expect(names.save.mock.calls).toEqual([["g", "もみじ"], ["g", null]]));
  expect(screen.getByText(/メールアドレスやアカウントの氏名は出しません/)).toBeTruthy();
});

it("名前の保存に失敗したら知らせ、入力を残す", async () => {
  const names = nameApi();
  names.save.mockRejectedValueOnce(new Error());
  open(api(), names);
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: /名前/ });
  fireEvent.change(input, { target: { value: "さくら" } });
  fireEvent.click(screen.getByRole("button", { name: "名前を保存" }));
  expect((await screen.findByRole("alert")).textContent).toBe("保存できませんでした。もう一度お試しください。");
  expect(input.value).toBe("さくら");
});
