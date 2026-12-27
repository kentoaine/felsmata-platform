import { describe, expect, it } from "vitest";
import { buildCallVariables, type CallContextInput } from "../../src/calls/call-context";
import { Db } from "../../src/db";
import { memoryRow, type MemoryRow } from "../../src/models";
import { activeMemories } from "../../src/memory/memory-search";
import { emptyDecision, usualPacing } from "../planning/usual-pacing";

const now = "2026-12-07T09:30:00+09:00";
const long: MemoryRow = {
  id: "00000000-0000-4000-8000-000000000001", kind: "long", body: "移動は30分", created_at: now, expires_at: null,
};
const short: MemoryRow = {
  id: "00000000-0000-4000-8000-000000000002", kind: "short", body: "明日は図書館へ行く", created_at: now, expires_at: null,
};
const place = memoryRow.parse({ ...long, context_kind: "place", body: "家では集中しにくい",
  context: { place: "home", stance: "avoid", load: "any" } });
const time = memoryRow.parse({ ...long, context_kind: "time", body: "夜のほうが重い作業が進む",
  context: { startMinute: 1260, endMinute: 60, weekdays: null, stance: "suits", load: "heavy" } });
const way = memoryRow.parse({ ...long, context_kind: "way", body: "先に図を描く", context: null });
const facts = Array.from({ length: 45 }, (_, i) => memoryRow.parse({
  ...long, id: crypto.randomUUID(), body: `授業${String(i)}の教材`, context_kind: i % 2 ? "fact" : null,
  context: null, created_at: new Date(Date.parse(now) + (i + 1) * 60000).toISOString(),
}));

function callMemory(input: Partial<Pick<CallContextInput, "memories" | "localMemories" | "recentSummaries" | "relatedMemories">>) {
  return buildCallVariables({
    kind: "morning", now, timeZone: "Asia/Tokyo",
    profile: {
      user_id: "00000000-0000-4000-8000-000000000003", display_name: "", life_context: "",
      bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
      metric_sources: {}, onboarded_at: null,
    },
    plan: {
      date: "2026-12-07", level: "steady", blocks: [], actionCount: 0, nextAction: null, events: [], sleepDebtMinutes: 0,
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", decision: emptyDecision, pacing: usualPacing,
    },
    tasks: [], categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [], ...input,
  }).memory;
}

describe("通話に渡す記憶", () => {
  it("古い要約・記憶・端末の記録も、目安の理由や作業時間の補正を通話に戻さない", () => {
    const result = callMemory({
      recentSummaries: ["今日の余裕の目安は低め。2個にする", "資料を先に出す"],
      memories: [{ ...long, body: "回復の傾向が低いので少なめ" }, { ...short, body: "easeToday=true" }],
      relatedMemories: [{ ...long, body: "sleep_band=low" }],
      localMemories: ["作業は2時間くらいかかる", "休息は体調のため", "移動は30分かかる"],
    });
    expect(result.split("\n")).toEqual(["前回までの通話: 資料を先に出す", "本人の端末の記録: 移動は30分かかる"]);
  });

  it("好みは種類ごとに全件、事実と従来の記憶は合わせて新しい40件、直近の要約3件・短期8件・端末12件を渡す", () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ ...short, body: `最近の予定${String(i)}`,
      created_at: new Date(Date.parse(now) + i * 60000).toISOString() }));
    const result = callMemory({
      memories: [...facts, way, place, time, { ...place, body: "図書館だと進む" }, ...recent],
      recentSummaries: ["直近", "前々回", "3回前", "4回前"],
      localMemories: [time.body, ...Array.from({ length: 13 }, (_, i) => `端末${String(i)}`)],
    });
    expect(result.split("\n")).toEqual([
      "前回までの通話: 直近", "前回までの通話: 前々回", "前回までの通話: 3回前",
      "【場所】", "・家では集中しにくい", "・図書館だと進む",
      "【時間帯】", "・夜のほうが重い作業が進む", "【進め方】", "・先に図を描く",
      ...facts.slice(-40).reverse().map(item => `覚えていること: ${item.body}`),
      ...recent.slice(-8).reverse().map(item => `最近のこと: ${item.body}`),
      ...Array.from({ length: 12 }, (_, i) => `本人の端末の記録: 端末${String(i)}`),
    ]);
  });

  it("40件より古く、取得の2ページ目にある場所・時間帯・進め方も通話に届く", async () => {
    const preferences = [
      ...Array.from({ length: 500 }, (_, i) => ({ ...way, id: crypto.randomUUID(), body: `進め方${String(i)}` })),
      place, time, way,
    ];
    const offsets: number[] = [];
    const db = new Db("https://db.example.invalid", "", "", url => {
      const query = new URL(url).searchParams;
      const limit = Number(query.get("limit"));
      if (query.get("kind") === "eq.short") {
        expect(query.get("expires_at")).toBe(`gt.${now}`);
        expect(limit).toBe(20);
        return Promise.resolve(Response.json([]));
      }
      expect(query.get("kind")).toBe("eq.long");
      expect(query.get("order")).toBe("confirmed_at.desc.nullslast,created_at.desc,id.asc");
      if (query.has("context_kind")) {
        expect(query.get("context_kind")).toBe("in.(place,time,way)");
        const offset = Number(query.get("offset"));
        offsets.push(offset);
        return Promise.resolve(Response.json(preferences.slice(offset, offset + limit)));
      }
      expect(query.get("or")).toBe("(context_kind.is.null,context_kind.eq.fact)");
      expect(limit).toBe(40);
      return Promise.resolve(Response.json([...facts].reverse().slice(0, limit)));
    });
    const active = await activeMemories(db, now);
    expect(offsets).toEqual([0, 500]);
    expect(active.long).toHaveLength(543);
    const memory = callMemory({ memories: active.long });
    for (const item of [place, time, way]) expect(memory).toContain(item.body);
    expect(memory).not.toContain("授業0の教材");
    expect(memory.match(/・進め方\d+/gu)).toHaveLength(500);
  });

  it("長期と短期の記憶にある本文は端末の行から除き、サーバーの各行を残す", () => {
    expect(callMemory({
      memories: [long, short, { ...short, id: "00000000-0000-4000-8000-000000000004", body: long.body }],
      localMemories: [short.body, long.body],
    }).split("\n")).toEqual([
      "覚えていること: 移動は30分",
      "最近のこと: 明日は図書館へ行く",
      "最近のこと: 移動は30分",
    ]);
  });

  it("重複しない端末の記録を元の順で出す", () => {
    expect(callMemory({
      memories: [long], localMemories: ["図書館に寄る", long.body, "朝に散歩する"],
    }).split("\n")).toEqual(["覚えていること: 移動は30分", "本人の端末の記録: 図書館に寄る", "本人の端末の記録: 朝に散歩する"]);
  });

  it("前後や連続する空白、全角半角、英字の大小が違っても重複とする", () => {
    expect(callMemory({
      memories: [{ ...short, body: "ＭＴＧ  Room Ａ" }], localMemories: ["  mtg\t  ROOM a　"],
    })).toBe("最近のこと: ＭＴＧ  Room Ａ");
  });

  it("正規化前の先頭300コードポイントが同じ端末記録を除き、300字目の絵文字が違う記録は残す", () => {
    const first299 = "㍉" + "あ".repeat(298);
    const prefix = first299 + "😀";
    const serverBody = prefix + "甲".repeat(100);
    const distinct = first299 + "😁";
    expect(callMemory({
      memories: [{ ...long, body: serverBody }],
      localMemories: [prefix, prefix + "乙".repeat(100), distinct],
    }).split("\n")).toEqual([`覚えていること: ${serverBody}`, `本人の端末の記録: ${distinct}`]);
  });

  it("本文の一部が一致する文と句点が異なる文を残す", () => {
    expect(callMemory({
      memories: [long], localMemories: ["移動は30分かかる", "30分", "移動は30分。"],
    }).split("\n")).toEqual([
      "覚えていること: 移動は30分", "本人の端末の記録: 移動は30分かかる", "本人の端末の記録: 30分", "本人の端末の記録: 移動は30分。",
    ]);
  });

  it("端末内で重複する記録は最初の表記と位置を残す", () => {
    expect(callMemory({ localMemories: ["Ｃａｆｅ Ａ", "本を返す", "cafe a"] }).split("\n")).toEqual([
      "本人の端末の記録: Ｃａｆｅ Ａ", "本人の端末の記録: 本を返す",
    ]);
  });

  it("空文字と空白だけの端末の記録を除く", () => {
    expect(callMemory({ localMemories: ["", "帰りに買い物", " \t　\n"] })).toBe("本人の端末の記録: 帰りに買い物");
  });

  it("端末の記録がすべて除かれても他の行を出し、何も残らないときだけ既定文を出す", () => {
    expect(callMemory({ localMemories: ["　"], memories: [long] })).toBe("覚えていること: 移動は30分");
    expect(callMemory({ localMemories: ["　"] })).toBe("まだ記録はない");
    expect(callMemory({})).toBe("まだ記録はない");
  });

  it("通話の要約と同じ端末の記録も残す", () => {
    expect(callMemory({
      recentSummaries: ["資料は水曜に出す"],
      localMemories: ["資料は水曜に出す"],
    }).split("\n")).toEqual([
      "前回までの通話: 資料は水曜に出す", "本人の端末の記録: 資料は水曜に出す",
    ]);
  });
});
