import { describe, expect, it } from "vitest";
import { buildCallVariables, type CallContextInput } from "../src/call-context";
import type { MemoryRow } from "../src/models";
import { usualPacing } from "./usual-pacing";

const now = "2026-12-07T09:30:00+09:00";
const long: MemoryRow = {
  id: "00000000-0000-4000-8000-000000000001", kind: "long", body: "移動は30分", created_at: now, expires_at: null,
};
const short: MemoryRow = {
  id: "00000000-0000-4000-8000-000000000002", kind: "short", body: "明日は図書館へ行く", created_at: now, expires_at: null,
};

function callMemory(input: Partial<Pick<CallContextInput, "memories" | "localMemories" | "recentSummaries" | "preparedNote">>) {
  return buildCallVariables({
    kind: "morning", now, timeZone: "Asia/Tokyo",
    profile: {
      user_id: "00000000-0000-4000-8000-000000000003", display_name: "", life_context: "",
      bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
      metric_sources: {}, onboarded_at: null,
    },
    plan: {
      date: "2026-12-07", level: "steady", blocks: [], events: [], sleepDebtMinutes: 0,
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", pacing: usualPacing,
    },
    tasks: [], categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [], ...input,
  }).memory;
}

describe("通話に渡す記憶", () => {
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
    expect(callMemory({ localMemories: ["　"], preparedNote: "帰る時間を確認する" })).toBe("帰る時間を確認する");
    expect(callMemory({ localMemories: ["　"] })).toBe("まだ記録はない");
    expect(callMemory({})).toBe("まだ記録はない");
  });

  it("通話の要約や下ごしらえと同じ端末の記録も残す", () => {
    // 要約と下ごしらえは記憶とは役割が異なるため、端末の記録との重複判定から外す。
    expect(callMemory({
      recentSummaries: ["資料は水曜に出す"], preparedNote: "朝は移動予定",
      localMemories: ["資料は水曜に出す", "朝は移動予定"],
    }).split("\n")).toEqual([
      "前回までの通話: 資料は水曜に出す", "本人の端末の記録: 資料は水曜に出す", "本人の端末の記録: 朝は移動予定", "朝は移動予定",
    ]);
  });
});
