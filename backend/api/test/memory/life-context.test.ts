import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { memoryChange, suitableMemory } from "../../src/memory/life-context";
import { proposeMemories } from "../../src/memory/memory-proposals";
import { memoryContext } from "../../src/memory/memory-context";
import { memoryRow } from "../../src/models";
import { fakeDb, request } from "../groups/group-request";

const examples = z.record(z.enum(["place", "time", "way", "fact"]), memoryContext).parse(
  JSON.parse(readFileSync(join(import.meta.dirname, "../../../supabase/tests/life_context.json"), "utf8")),
);
const row = {
  id: crypto.randomUUID(), body: "夜のほうが重い作業が進む", kind: "long",
  created_at: "2026-12-12T15:00:00Z", expires_at: null,
};
const when = { consent: true, observed: "2026-12-11", today: "2026-12-13" };
const env = { ANTHROPIC_API_KEY: "test", OPENAI_API_KEY: "", OPENAI_MODEL: "" };

function respond(changes: object[]) {
  const messages: string[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const request = z.object({ messages: z.tuple([z.object({ content: z.string() })]) })
      .parse(JSON.parse(z.string().parse(init.body)));
    messages.push(request.messages[0].content);
    return Promise.resolve(Response.json({
      stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }],
    }));
  });
  return messages;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("生活文脈の形と通話後の整理", () => {
  it("SQL の追加・変更例と API の記憶・確認項目は同じ形を受け付ける", () => {
    for (const [kind, example] of Object.entries(examples)) {
      expect(example.contextKind).toBe(kind);
      const stored = { ...row, context_kind: kind, context: example.context };
      expect(memoryRow.parse(stored)).toEqual(stored);
      expect(memoryChange.parse({ action: "add", ...example })).toEqual({ action: "add", ...example });
    }
    expect(memoryRow.parse(row)).toEqual(row);
    expect(memoryChange.parse({ action: "update", id: row.id, before: row.body })).toMatchObject({ action: "update" });
  });

  it("記憶の一覧は新旧の行を合わせて返し、本人の識別子を含めない", async () => {
    const time = { ...row, context_kind: "time", context: examples.time.context };
    const legacy = { ...row, id: crypto.randomUUID(), body: "授業は水曜", created_at: "2026-12-13T00:00:00Z" };
    fakeDb().mockImplementation(url => {
      expect(url.pathname).toBe("/rest/v1/fm_memories");
      if (url.searchParams.get("kind") === "eq.short") return Response.json([]);
      const memory = url.searchParams.has("context_kind") ? time : legacy;
      return Response.json([{ ...memory, user_id: crypto.randomUUID() }]);
    });
    const response = await request("GET", "/v1/memories");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ memories: [legacy, time] });
  });

  it("本人が話した場所名と予定名を残し、時間帯の変更に元の本文を添える", async () => {
    const place = "場所名は南図書館。家では重い作業に集中しにくい";
    const fact = "予定のタイトルは読書ゼミ。水曜3限にある";
    const time = "月曜と水曜は夜から翌1時まで重い作業が進む";
    const messages = respond([
      { action: "add", body: place, ...examples.place },
      { action: "add", body: fact, ...examples.fact },
      { action: "add", body: time, ...examples.time },
    ]);
    const transcript = [place, fact, time].map(text => `本人: ${text}`).join("\n");
    const previous = memoryRow.parse({ ...row, context_kind: "time", context: { ...examples.time.context, weekdays: null } });
    const proposals = await proposeMemories(env, transcript, [previous], when);
    expect(messages).toHaveLength(1);
    expect(JSON.parse(messages[0] ?? "{}")).toMatchObject({ transcript });
    expect(proposals).toEqual([
      { title: place, memoryChange: { action: "add", ...examples.place } },
      { title: fact, memoryChange: { action: "add", ...examples.fact } },
      { title: time, replacement: { target: "memory", relation: "refines", id: row.id, before: row.body }, memoryChange: { action: "update", id: row.id, before: row.body, ...examples.time } },
    ]);
  });

  it.each([
    ["体 調が悪い", "病気の話", "薬を飲む", "午後に休息を取る"],
    ["35.12345, 139.12345", "－３５．１２３、－１３９．４５６", "35.1 139.2", "緯度と経度の数値"],
    ["35.12345° N, 139.12345° E", "35 . 123、139 . 456", "lat=35.1 lng=139.2", "北緯35度・東経139度"],
    ["35.1°N 139.2°E", "35.1 S 139.2 W", "35.1 / 139.2", "35.1 -139.2"],
  ])("体調・病気・薬・休息と座標を入力と提案の両方から除く %#", async (...blocked) => {
    const safe = "図から先に作る";
    const messages = respond([...blocked, safe].map(body => ({ action: "add", body, ...examples.way })));
    const proposals = await proposeMemories(env, [...blocked, safe].join("\n"), [], when);
    expect(JSON.parse(messages[0] ?? "{}")).toEqual({ transcript: safe, memories: [] });
    expect(proposals.map(p => p.title)).toEqual([safe]);
    expect(suitableMemory("現在地の近くの図書館では集中できる")).toBe(true);
  });

  it("不正な案だけを除き、別の有効な案と同じ対象への正しい変更を残す", async () => {
    const edit = { action: "add", body: "研究室では集中できる" };
    const place = { contextKind: "place", context: { place: "work", stance: "suits", load: "any" } };
    respond([
      { ...edit, ...place, context: { ...place.context, latitude: 1 } },
      { action: "add", body: "朝は集中できる", contextKind: "time", context: null },
      { action: "add", body: "資料を読むのが好き", contextKind: "way", context: place.context },
      { ...edit, ...place },
      { action: "add", body: "ゼミは水曜3限", ...examples.fact },
    ]);
    const previous = memoryRow.parse({ ...row, body: "研究室では集中しにくい",
      context_kind: "place", context: { ...place.context, stance: "avoid" } });
    expect(await proposeMemories(env, "本人: 研究室では集中できる。ゼミは水曜3限", [previous], when)).toEqual([
      { title: edit.body, replacement: { target: "memory", relation: "contradicts", id: row.id, before: previous.body },
        memoryChange: { action: "update", id: row.id, before: previous.body, ...place } },
      { title: "ゼミは水曜3限", memoryChange: { action: "add", ...examples.fact } },
    ]);
  });

  it("同じ発言の繰り返しと同意がない通話は外に出さない", async () => {
    const messages = respond([]);
    expect(await proposeMemories(env, "本人: 夜のほうが 重い作業が進む。", [memoryRow.parse(row)], when)).toEqual([]);
    expect(await proposeMemories(env, "本人: 図から始める", [], { ...when, consent: false })).toEqual([]);
    expect(messages).toEqual([]);
  });

  const time = { startMinute: 1260, endMinute: 60, weekdays: [2, 4], stance: "suits", load: "heavy" };
  it.each([
    { startMinute: 0, endMinute: 1440, weekdays: null },
    { startMinute: 1439, endMinute: 1, weekdays: [7] },
    { startMinute: 1260, endMinute: 60, weekdays: [2, 4] },
  ])("終了が早ければ開始曜日から翌日にまたがる1件として保持する %#", (window) => {
    const input = { contextKind: "time", context: { ...time, ...window } };
    expect(memoryContext.parse(input)).toEqual(input);
  });

  it.each([
    { startMinute: -1 }, { startMinute: 1440 }, { endMinute: 0 }, { endMinute: 1441 },
    { startMinute: 60 }, { endMinute: 60.5 }, { weekdays: [] }, { weekdays: [1, 1] },
    { weekdays: [0] }, { weekdays: [8] }, { weekdays: [2.5] }, { stance: "unknown" }, { load: "normal" },
    { place: "home" },
  ])("範囲外、同時刻、曖昧な曜日や余分な欄を受け付けない %#", (patch) => {
    const invalid = { contextKind: "time", context: { ...time, ...patch } };
    expect(memoryContext.safeParse(invalid).success).toBe(false);
    expect(memoryChange.safeParse({ action: "add", ...invalid }).success).toBe(false);
  });
});
