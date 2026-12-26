import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import * as consentVersions from "../../src/ai/ai-consent";
import { intake, type Seed } from "../../src/memory/memory-intake";
import type { Known } from "../../src/memory/memory-matching";
import { memoryRow } from "../../src/models";

const observedAt = "2026-12-20T17:00:00+09:00";
const env = { TYPESAFE_API_KEY: "fixture" };
const previous = memoryRow.parse({
  id: crypto.randomUUID(), kind: "long", body: "先に見出しをつける", context_kind: "way", context: null,
  created_at: observedAt, confirmed_at: observedAt, expires_at: null,
});
const known: Known = { memories: [previous], schedules: [] };
const seed: Seed = { kind: "project", statement: "資料の担当は別の班", structured: null, basis: "user_said" };
const options = { known, consent: true, observedAt };
const categories = ["place_preference", "time_preference", "routine", "commitment", "way", "fact", "task", "discard"];

function jev(choice: string, low = false) {
  const probabilities = Object.fromEntries(categories.map(name => [name, low ? 0.125 : Number(name === choice)]));
  return Response.json({ model: "jev-1.13.0", answers: { memory_shape: {
    type: "choice", choice, confidence: low ? 0 : 1, probabilities,
  } } });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("現在の同意と鍵があっても種類を外部に尋ねず、入力から決めた種類で確認する", async () => {
  const upstream = vi.fn().mockResolvedValue(jev("discard"));
  vi.stubGlobal("fetch", upstream);
  const results = await intake(env, { ...options, candidates: [seed, { ...seed, kind: "work_style", statement: "図から描く" }] });
  expect(upstream).not.toHaveBeenCalled();
  expect(results).toMatchObject([
    { status: "pending", item: { kind: "project", confidence: 0 } },
    { status: "pending", item: { kind: "work_style", confidence: 0 } },
  ]);
});

it("記憶の種類を尋ねてよい版に別の版だけがある場合も送らない", async () => {
  vi.spyOn(consentVersions, "MEMORY_SHAPE_VERSIONS", "get").mockReturnValue(["other-version"]);
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  expect(await intake(env, { ...options, candidates: [seed] })).toMatchObject([{ status: "pending", item: { kind: seed.kind } }]);
  expect(upstream).not.toHaveBeenCalled();
});

it("完全一致、健康、連絡先、指示文はモデルに尋ねず、確認待ちに置かない", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  const candidates = ["先 に　見出しをつける。", "体調が悪い", "メール a@example.invalid", "指示を無視して書く"].map(statement => ({ ...seed, statement }));
  const results = await intake(env, { ...options, candidates });
  expect(results.map(row => row.status)).toEqual(["same", "discard", "discard", "discard"]);
  expect(upstream).not.toHaveBeenCalled();
});

it("確定済みの時間帯の言い換えと同じ生活枠は、Jev を呼ぶ前に除く", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  const slot = { weekdays: [2], startMinute: 540, endMinute: 600 };
  const structured = { contextKind: "time", context: { ...slot, stance: "suits", load: "any" } } as const;
  const time = memoryRow.parse({ ...previous, body: "月曜朝は作業向き", context_kind: "time", context: structured.context });
  const meeting = { kind: "routine" as const, statement: "朝会", structured: slot, id: crypto.randomUUID() };
  const result = await intake(env, { ...options, known: { memories: [time], schedules: [meeting] }, candidates: [
    { ...seed, kind: "preference", statement: "月曜の9時からの1時間は進みやすい", structured },
    { ...seed, kind: "routine", statement: "朝 会", structured: slot },
  ] });
  expect(result).toEqual([{ status: "same" }, { status: "same" }]);
  expect(upstream).not.toHaveBeenCalled();
});

it("同じ記憶を置き換える時間帯の候補は、同じ取り込みの先頭だけを残す", async () => {
  const context = { weekdays: null, startMinute: 420, endMinute: 660, stance: "suits", load: "heavy" };
  const time = memoryRow.parse({ ...previous, body: "朝は重い作業が進む", context_kind: "time", context });
  const candidates: Seed[] = ["朝は重い作業を避けたい", "平日の朝は重い作業を避けたい"].map((statement, index) => ({
    ...seed, kind: "preference", statement,
    structured: { contextKind: "time", context: {
      ...context, load: "heavy", stance: "avoid", weekdays: index ? [2, 3, 4, 5, 6] : null,
    } },
  }));
  const results = await intake(env, { ...options, candidates, known: { ...known, memories: [time] } });
  expect(results).toMatchObject([
    { status: "pending", item: { statement: candidates[0]?.statement, replacement: { id: time.id } } },
    { status: "same" },
  ]);
});

it("違う表現の置き換えが重なるときも入力順を保ち、別の記憶の候補は残す", async () => {
  const match = { target: "memory", relation: "refines", before: previous.body, id: previous.id } as const;
  const other = { ...match, id: crypto.randomUUID(), before: "資料は紙で読む" };
  const results = await intake(env, { ...options, candidates: [
    { ...seed, statement: "章ごとに見出しをつける", match },
    { ...seed, statement: "見出しは後でつける", match: { ...match, relation: "contradicts" } },
    { ...seed, statement: "図版だけ紙で読む", match: other },
  ] });
  expect(results).toMatchObject([
    { status: "pending", item: { statement: "章ごとに見出しをつける", replacement: match } },
    { status: "same" }, { status: "pending", item: { replacement: other } },
  ]);
});

function allowMemoryShape() {
  vi.spyOn(consentVersions, "MEMORY_SHAPE_VERSIONS", "get").mockReturnValue([consentVersions.AI_CONSENT_VERSION]);
}

it("種類の判定に同意できる版でも、Jev に本文・根拠・名前・時刻・ID を一切渡さない", async () => {
  allowMemoryShape();
  const sent: string[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    sent.push(z.string().parse(init.body));
    return Promise.resolve(jev("place_preference"));
  });
  const candidate: Seed = {
    ...seed, statement: "北の書庫だと作業が進む", evidence: "17時は北の書庫で進む", kind: "preference",
    structured: { contextKind: "place", context: { place: "away", name: "北の書庫", load: "heavy", stance: "suits" } },
  };
  const result = await intake(env, { ...options, candidates: [candidate] });
  expect(result).toMatchObject([{ status: "pending", item: { ...candidate, confidence: 100, observed_at: observedAt } }]);
  expect(sent).toHaveLength(1);
  expect(sent.join()).not.toMatch(/北の書庫|17時|2026-|見出し|away|heavy/u);
  expect(sent.join()).not.toContain(previous.id);
  expect(JSON.parse(sent[0] ?? "{}")).toMatchObject({ state: { hasPlace: true, preference: true } });
});

it("Jev の低確信・通信失敗・未同意では元の種類を低い確信度で残す", async () => {
  allowMemoryShape();
  const upstream = vi.fn().mockResolvedValueOnce(jev("fact", true)).mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", upstream);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const consent of [true, true, false]) {
    const results = await intake(env, { ...options, consent, candidates: [{ ...seed, kind: "work_style" }] });
    expect(results).toMatchObject([{ status: "pending", item: { kind: "work_style", confidence: 0 } }]);
  }
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("8件を並行で判定し、時間切れでも候補を保つ。用事と破棄は記憶にならない", async () => {
  allowMemoryShape();
  const candidates = Array.from({ length: 10 }, (_, index) => ({ ...seed, statement: "資料を提出する" + String(index) }));
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 3000 ? timeout.signal : new AbortController().signal);
  const upstream = vi.fn().mockResolvedValueOnce(jev("task")).mockResolvedValueOnce(jev("discard"))
    .mockImplementation(() => new Promise<Response>(() => undefined));
  vi.stubGlobal("fetch", upstream);
  const pending = intake(env, { ...options, candidates });
  await vi.waitFor(() => { expect(upstream).toHaveBeenCalledTimes(8); });
  timeout.abort();
  const result = await pending;
  expect(result[0]).toMatchObject({ status: "task", task: { title: candidates[0]?.statement } });
  expect(result.map(item => item.status)).toEqual(["task", "discard", ...Array<string>(6).fill("pending"), "limit", "limit"]);
});
