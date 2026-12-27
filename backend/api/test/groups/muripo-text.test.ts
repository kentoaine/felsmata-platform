import { afterEach, assert, expect, it, vi } from "vitest";
import { draftInstructions, insertMeeting, template, validDraft, type DraftStyle } from "../../src/groups/muripo-text";
import { composeMuripo } from "../../src/ai/sarashina";

const style = { kind: "decline", tone: "polite" } as const;
const content = "お疲れさまです。今回は「{{meeting}}」への参加を辞退いたします。";
const model = "sarashina3.2-mini-thinking";
const env = { SARASHINA_API_KEY: "fixture", SARASHINA_MODEL: model };
const message = { role: "assistant", content };
const choice = { finish_reason: "stop", message };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["decline", "reschedule", "async"] as const)("%s のひな形は調子ごとに検証でき、題名を1回だけ差し込む", kind => {
  for (const tone of ["polite", "brief"] as const) {
    const text = template({ kind, tone });
    expect(validDraft(text, { kind, tone })).toBe(true);
    expect(insertMeeting(text, "資料の確認").split("資料の確認")).toHaveLength(2);
    expect(insertMeeting(text, "確認$&")).toContain("確認$&");
    expect(insertMeeting(text, "リリース 2.0")).toContain("「リリース 2.0」");
    expect(insertMeeting(text, "資料の確認")).not.toContain("{{");
  }
});

it("本文に適した種類と会議名の印を要求する", () => {
  expect(validDraft(content, style)).toBe(true);
  expect(validDraft(content, { ...style, kind: "async" })).toBe(false);
  for (const bad of ["", "{{meeting}}", content.repeat(2), content.replace("{{meeting}}", "別の予定"),
    content.replace("{{meeting}}", "{{meeting}}{{meeting}}"), "あ".repeat(200) + content]) {
    expect(validDraft(bad, style)).toBe(false);
  }
});

it.each([
  "診断が必要です。", "治療中です。", "必ず治ります。", "予防に効果があります。", "体調が悪いです。", "風邪のため、",
  "少し熱があるので、", "頭痛です。", "休むべきです。", "休んでください。", "９０点", "七十点", "睡眠は6時間です。",
  "！", "!", "\u{1f642}", "\u{1f1ef}\u{1f1f5}", "https://example.invalid", "＠全員", "<@peer>", "@here",
  "体\u200b調", "{{other}}", "ほかの人に送信済みです。",
])("禁じた説明・指示・記号を本文に足せない %#", extra => {
  expect(validDraft(extra + content, style)).toBe(false);
  expect(validDraft(content + extra, style)).toBe(false);
});

it.each([
  "連絡@here", "全体会議！", "連絡\n<@peer>", "https://example.invalid", "確認\u{1f642}", "{{meeting}}", "体調 80点",
  "七十点", "HRVの確認", "頭が痛い", "休みましょう", "必ず治ります", "風邪のため", "３８℃", "120mmHg", "寝不足",
  "資料」には出てください。「会議", "連絡\u2028別の行", "\u{1f3fd}", "＠全員", "example.invalid",
])(
  "題名からメンションや説明を差し込まない %#", title => {
    expect(insertMeeting(content, title)).toBe("お疲れさまです。今回は「会議」への参加を辞退いたします。");
  });

it("低い思考レベルで8秒まで待ち、暗号化された思考は読まずに本文だけを返す", async () => {
  const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(Response.json({ model, choices: [{ ...choice, message: { ...message, reasoning: "x".repeat(70_000) } }] })));
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", upstream);
  expect(await composeMuripo(env, style)).toBe(content);
  expect(timeout).toHaveBeenCalledWith(8000);
  expect(upstream).toHaveBeenCalledExactlyOnceWith("https://api.sarashina.ai/v1/chat/completions", expect.objectContaining({
    method: "POST", redirect: "manual",
  }));
  const init = upstream.mock.calls[0]?.[1];
  assert(typeof init?.body === "string");
  expect(init.signal).toBe(timeout.mock.results[0]?.value);
  expect(JSON.parse(init.body)).toEqual({
    model, stream: false, reasoning_effort: "low", max_completion_tokens: 4096,
    messages: [{ role: "system", content: draftInstructions(style) }, { role: "user", content: JSON.stringify(style) }],
  });
});

it("未設定・別モデル・余分な入力はいずれも送らない", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  expect(await composeMuripo({}, style)).toBeUndefined();
  expect(await composeMuripo({ ...env, SARASHINA_MODEL: "other" }, style)).toBeUndefined();
  const extra: DraftStyle & { title: string } = { ...style, title: "資料の確認" };
  await expect(composeMuripo(env, extra)).rejects.toThrow();
  expect(upstream).not.toHaveBeenCalled();
});

it.each([
  { model: "other", choices: [choice] }, { model, choices: [choice, choice] },
  { model, choices: [{ ...choice, finish_reason: "length" }] },
  ...[{ role: "user" }, { tool_calls: [{}] }, { refusal: "理由" }, { content: "説明" + content },
    { reasoning: "x".repeat(262_144) }].map(change => ({ model, choices: [{ ...choice, message: { ...message, ...change } }] })),
])("途中で切れた文、拒否、検証できない応答は返さず、本文をログに残さない %#", async data => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(data)));
  expect(await composeMuripo(env, style)).toBeUndefined();
  expect(log.mock.calls).toEqual([["Sarashina", "chat_completions", 200]]);
});
