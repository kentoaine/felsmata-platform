import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../src/api";
import { meetingRepository, type Meeting } from "../../src/meetings/meetings";
import { muripoApi, type DraftResult } from "../../src/muripo/muripo";
import { MuripoPage } from "../../src/muripo/MuripoPage";
import type { MuripoDestinationProps } from "../../src/muripo/MuripoEditor";

const meeting: Meeting = {
  groupId: "g", id: "one", title: "資料の確認", createdBy: "peer", participantIds: ["me", "peer"],
  meetingUrl: null, startAt: "2026-12-19T10:00:00+09:00", endAt: "2026-12-19T10:45:00+09:00",
};
const none = { source: "none", draft: null } as const;
const judge = { ...none, decision: "unavailable", reason: "needs_judge_consent" } as const;
const generate = { ...none, decision: "allowed", reason: "needs_generate_consent" } as const;
const denied = { ...none, decision: "denied", reason: "denied" } as const;
const unavailable = { ...none, decision: "unavailable", reason: "judge_unavailable" } as const;
const ai = { decision: "allowed", source: "sarashina", reason: "ready", draft: "「資料の確認」は欠席いたします。" } as const;
const template = { ...ai, source: "template", reason: "requested", draft: "「資料の確認」は欠席します。" } as const;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "文面" });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const visible = () => act(() => { document.dispatchEvent(new Event("visibilitychange")); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T09:00:00+09:00"));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open(withAssistant = true) {
  const get = vi.spyOn(meetingRepository, "get").mockResolvedValue(meeting);
  const draft = vi.spyOn(muripoApi, "draft").mockResolvedValue(ai);
  const save = vi.spyOn(muripoApi, "setConsent").mockResolvedValue({ judge: true, generate: true });
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = render(<MemoryRouter><MuripoPage groupId="g" meetingId="one" userId="me" /></MemoryRouter>);
  await screen.findByRole("textbox");
  if (withAssistant) fireEvent.click(screen.getByText("AI で下書き（任意）"));
  return { get, draft, save, writeText, view };
}

it("本人の非同期回答に合わせて用件を選び、例文の操作まで本文を書かない", async () => {
  vi.spyOn(meetingRepository, "get").mockResolvedValue({ ...meeting,
    attendance: new Map([["peer", "declined"], ["me", "async"]]) });
  render(<MemoryRouter><MuripoPage groupId="g" meetingId="one" userId="me" /></MemoryRouter>);
  await screen.findByRole("textbox");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "非同期での参加" }).checked).toBe(true);
  expect(field().value).toBe("");
  click("例文を使う");
  expect(field().value).not.toContain("欠席");
  expect(field().value.length).toBeGreaterThan(0);
});

it("判定前から本人が書ける。本文はコピー操作のときにだけ渡す", async () => {
  const { draft, save, writeText } = await open(false);
  expect(screen.getByText(/手入力と例文に AI の同意は不要/)).toBeTruthy();
  expect(screen.getByText("AI で下書き（任意）").closest("details")?.open).toBe(false);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "辞退" }).checked).toBe(true);
  expect(screen.queryByRole("button", { name: /送る/ })).toBeNull();
  expect(button("コピー").disabled).toBe(true);
  type("  ");
  expect(button("コピー").disabled).toBe(true);
  type(" 今回は欠席します。\nよろしくお願いします。");
  expect(writeText).not.toHaveBeenCalled();
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(" 今回は欠席します。\nよろしくお願いします。");
  expect(draft).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  type("訂正します。");
  expect(screen.queryByText("コピーしました")).toBeNull();
});

it("選んだ例文だけを入れ、本人が直したあとは用件を替えても上書きしない", async () => {
  const { draft, save, writeText } = await open(false);
  expect(field().value).toBe("");
  click("例文を使う");
  expect(field().value).toBe("今回の会議は欠席します。");
  fireEvent.click(screen.getByRole("radio", { name: "日程の変更" }));
  expect(field().value).toBe("会議を別の日時に変更できますか。");
  fireEvent.click(screen.getByRole("radio", { name: "非同期での参加" }));
  expect(field().value).toBe("会議にはメッセージで参加してもよろしいでしょうか。");
  type("確認事項はメッセージでお送りします。");
  fireEvent.click(screen.getByRole("radio", { name: "辞退" }));
  expect(field().value).toBe("確認事項はメッセージでお送りします。");
  expect(screen.queryByRole("button", { name: "例文を使う" })).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(draft).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("チェックを分けて同意を保存し、毎回入口から作り直す。本人が直した文だけをコピーする", async () => {
  const { draft, save, writeText } = await open();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "丁寧" }).checked).toBe(true);
  draft.mockResolvedValueOnce(judge).mockResolvedValueOnce(generate);
  click("文面を作る");
  await screen.findByText("今は生成しません");
  expect(button("同意して判定する").disabled).toBe(true);
  expect(screen.queryByText(/ひな形/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Jev/ }));
  click("同意して判定する");
  await screen.findByText("生成できます");
  expect(button("同意して作る").disabled).toBe(true);
  expect(screen.getByText(/学習や開発/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /Sarashina/ }));
  click("同意して作る");
  await screen.findByText("AI の下書き");
  expect(save.mock.calls).toEqual([["judge", true], ["generate", true]]);
  expect(draft.mock.calls.map(args => args.slice(0, 5))).toEqual(Array(3).fill(["g", "one", "decline", "polite", false]));
  expect(field().value).toBe(ai.draft);
  expect(document.activeElement).toBe(field());
  expect(document.querySelectorAll("button.primary")).toHaveLength(1);
  expect(document.body.textContent).not.toMatch(/体調|診断|休むべき|[0-9]点|実測値|！|\p{Extended_Pictographic}/u);
  type("文を直しました。");
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("文を直しました。");
});

it("種類と調子を選び、生成に同意せずひな形を選んでも再判定する", async () => {
  const { draft, save } = await open();
  draft.mockResolvedValueOnce(generate).mockResolvedValueOnce({ ...template, draft: "日程を変更できますか。" });
  for (const name of ["日程の変更", "簡潔"]) fireEvent.click(screen.getByRole("radio", { name }));
  click("文面を作る");
  fireEvent.click(await screen.findByRole("button", { name: "Jev で再判定してひな形を使う" }));
  await screen.findByText("ひな形");
  expect(screen.getByText(/文面に AI は使っていません/)).toBeTruthy();
  expect(field().value).toBe("日程を変更できますか。");
  expect(draft.mock.calls.map(args => args.slice(2, 5))).toEqual([["reschedule", "brief", false], ["reschedule", "brief", true]]);
  expect(save).not.toHaveBeenCalled();
  draft.mockResolvedValueOnce(denied);
  click("作り直す");
  await screen.findByText("今は生成しません");
  expect(field().value).toBe("");
  expect(screen.queryByText("ひな形")).toBeNull();
});

it.each([denied, unavailable, { ...unavailable, reason: "changed" } as const])("判定で停止・判定不能でも手書きで進める $reason", async reply => {
  const { draft, writeText } = await open();
  draft.mockResolvedValueOnce(reply);
  click("文面を作る");
  await screen.findByText("今は生成しません");
  if (reply.reason === "judge_unavailable") expect(screen.getByText("判定できませんでした。")).toBeTruthy();
  expect(screen.queryByText(/ひな形|体調|診断|実測値/)).toBeNull();
  expect(field().value).toBe("");
  type("別の日に相談できますか。");
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledWith("別の日に相談できますか。");
});

it.each([judge, generate])("同意をやめても手書きを残す $reason", async reply => {
  const { draft, save } = await open();
  draft.mockResolvedValueOnce(reply);
  type("手書きの文");
  click("文面を作る");
  fireEvent.click(await screen.findByRole("button", { name: "やめる" }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(field().value).toBe("手書きの文");
  expect(save).not.toHaveBeenCalled();
  expect(draft).toHaveBeenCalledOnce();
});

it("同意画面を閉じても手入力の用件を変えられ、例文のコピーに同意や再判定は要らない", async () => {
  const { draft, save, writeText } = await open();
  draft.mockResolvedValueOnce(judge);
  click("文面を作る");
  await screen.findByRole("checkbox", { name: /Jev/ });
  fireEvent.click(screen.getByText("AI で下書き（任意）"));
  fireEvent.click(screen.getByRole("radio", { name: "日程の変更" }));
  click("例文を使う");
  click("コピー");
  await screen.findByText("コピーしました");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("会議を別の日時に変更できますか。");
  expect(save).not.toHaveBeenCalled();
  expect(draft).toHaveBeenCalledOnce();
});

it("ひな形を選んだあとに Jev の同意が切れても、再同意で生成に切り替えない", async () => {
  const { draft, save } = await open();
  draft.mockResolvedValueOnce(generate).mockResolvedValueOnce(judge).mockResolvedValueOnce(template);
  click("文面を作る");
  fireEvent.click(await screen.findByRole("button", { name: "Jev で再判定してひな形を使う" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /Jev/ }));
  click("同意して判定する");
  await screen.findByText("ひな形");
  expect(save).toHaveBeenCalledExactlyOnceWith("judge", true);
  expect(draft.mock.calls.map(args => args[4])).toEqual([false, true, true]);
});

it("同意を保存できなければ判定を再開せず、手書きの文面を残す", async () => {
  const { draft, save } = await open();
  draft.mockResolvedValueOnce(generate);
  save.mockRejectedValueOnce(new Error());
  type("手書きの文");
  click("文面を作る");
  fireEvent.click(await screen.findByRole("checkbox"));
  click("同意して作る");
  await screen.findByText("同意を保存できませんでした。");
  expect(draft).toHaveBeenCalledOnce();
  expect(field().value).toBe("手書きの文");
});

it("同意の保存中に画面を閉じたら判定を再開しない", async () => {
  const { draft, save, view } = await open();
  draft.mockResolvedValueOnce(judge);
  let finish: (() => void) | undefined;
  const saved = new Promise<{ judge: boolean; generate: boolean }>(resolve => { finish = () => resolve({ judge: true, generate: false }); });
  save.mockReturnValueOnce(saved);
  click("文面を作る");
  fireEvent.click(await screen.findByRole("checkbox"));
  click("同意して判定する");
  view.unmount();
  assert(finish);
  finish();
  await saved;
  expect(draft).toHaveBeenCalledOnce();
});

it.each(["disabled", "not_configured", "generation_failed"] as const)("ひな形を AI の下書きと区別する %s", async reason => {
  const { draft } = await open();
  draft.mockResolvedValueOnce({ ...template, reason });
  click("文面を作る");
  await screen.findByText("ひな形");
  expect(screen.getByText(/文面に AI は使っていません/)).toBeTruthy();
  expect(screen.queryByText("AI の下書き")).toBeNull();
  expect(field().value).toBe(template.draft);
});

it("応答待ちも編集でき、新しい下書きで手書きを上書きしない", async () => {
  const { draft } = await open();
  let finish: ((reply: DraftResult) => void) | undefined;
  draft.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click("文面を作る");
  expect(button("確認中").disabled).toBe(true);
  field().focus();
  type("手書きの文");
  assert(finish);
  finish(ai);
  await screen.findByText("新しい文面");
  expect(field().value).toBe("手書きの文");
  expect(document.activeElement).toBe(field());
  click("入力した文面を残す");
  expect(field().value).toBe("手書きの文");
  click("作り直す");
  await screen.findByText("新しい文面");
  click("新しい文面に置き換える");
  expect(field().value).toBe(ai.draft);
});

it("作り直しの途中で空欄に戻した場合も、自動で書き込まない", async () => {
  const { draft } = await open();
  click("文面を作る");
  await screen.findByText("AI の下書き");
  let finish: ((reply: DraftResult) => void) | undefined;
  draft.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click("作り直す");
  type("");
  assert(finish);
  finish(template);
  await screen.findByText("新しい文面");
  expect(field().value).toBe("");
  expect(screen.queryByText("AI の下書き")).toBeNull();
  expect(button("コピー").disabled).toBe(true);
  click("入力した文面を残す");
  expect(screen.queryByText("ひな形")).toBeNull();
});

it("制限とクリップボードの失敗を伝え、本文を選択して残す", async () => {
  const { draft, writeText } = await open();
  draft.mockRejectedValueOnce(new ApiRequestError("POST", 429));
  writeText.mockRejectedValueOnce(new Error());
  type("手書きの文");
  click("文面を作る");
  await screen.findByText(/少し待って/);
  click("コピー");
  await screen.findByText(/コピーできませんでした/);
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, field().value.length]);
  expect(field().value).toBe("手書きの文");
});

it("画面に戻ったときと会議の終了時に手書きを失わない", async () => {
  const { get, writeText } = await open();
  type("手書きの文");
  get.mockResolvedValueOnce({ ...meeting, title: "資料の確認と相談" });
  visible();
  await screen.findByText("資料の確認と相談");
  expect(field().value).toBe("手書きの文");
  vi.setSystemTime(new Date(meeting.endAt));
  visible();
  await screen.findByText("終了した会議です。");
  expect(screen.queryByText("文面を作る")).toBeNull();
  click("コピー");
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("手書きの文"));
});

it("一時的な読み込み失敗でも手書きは残し、権限を失ったら表示しない", async () => {
  const { get } = await open();
  type("手書きの文");
  get.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new ApiRequestError("GET", 403));
  visible();
  await screen.findByText("会議を更新できませんでした。");
  expect(field().value).toBe("手書きの文");
  expect(screen.queryByText("文面を作る")).toBeNull();
  click("再試行");
  await screen.findByText("会議を読み込めませんでした。");
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("別の会議へ移った直後の読み込み失敗で前の文面や題名を出さない", async () => {
  const { get, view } = await open();
  type("手書きの文");
  get.mockRejectedValueOnce(new Error());
  view.rerender(<MemoryRouter><MuripoPage groupId="g" meetingId="other" userId="me" /></MemoryRouter>);
  await screen.findByText("会議を読み込めませんでした。");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(meeting.title)).toBeNull();
});

it("次の送り先部品に会議と編集後の本文を渡し、会議を替えたら本文を引き継がない", async () => {
  const { get, view } = await open();
  const destination = vi.fn<(props: MuripoDestinationProps) => null>(() => null);
  const page = (id: string) => <MemoryRouter><MuripoPage groupId="g" meetingId={id} userId="me" Destination={destination} /></MemoryRouter>;
  view.rerender(page("one"));
  type("手書きの文");
  const props = destination.mock.calls.at(-1)?.[0];
  assert(props);
  const { actions, onSent, ...input } = props;
  expect(input).toEqual({ meeting, userId: "me", kind: "decline", text: "手書きの文", disabled: false });
  expect(actions).toBeTypeOf("function");
  expect(onSent).toBeTypeOf("function");
  get.mockResolvedValue({ ...meeting, id: "other", title: "相談" });
  view.rerender(page("other"));
  await screen.findByText("相談");
  expect(field().value).toBe("");
});
