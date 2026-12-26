import { expect, it } from "vitest";
import { z } from "zod";
import { Db } from "../../src/db";
import { contextFor } from "../../src/memory/memory-search";
import { timeBandsFor } from "../../src/planning/time-preferences";

const now = "2026-12-26T10:00:00Z";
const old = "2022-01-01T10:00:00Z";
const fact = (body: string) => ({
  id: crypto.randomUUID(), kind: "long", context_kind: "fact", body, context: null, created_at: old, expires_at: null,
  source: "call", basis: "said", confidence: 90, confirmed_at: old, superseded_by: null, superseded_at: null,
});
const inferred = { ...fact("以前の推測"), basis: "inferred", confirmed_at: null, created_at: "2023-01-01T10:00:00Z" };
const current = fact("資料の最初に見出しを置く");
const past = { ...fact("使わない手順"), superseded_by: current.id, superseded_at: now };
const privateFact = fact("血圧の記録");
const active = [inferred, past, current, privateFact];

function setup(rows: object[]) {
  const used: string[][] = [];
  const queries: URLSearchParams[] = [];
  const db = new Db("https://db.example.invalid", "fixture", "fixture", (url, init) => {
    const target = new URL(url);
    if (target.pathname.endsWith("/fm_use_memories")) {
      used.push(z.object({ p_ids: z.uuid().array() }).parse(JSON.parse(typeof init.body === "string" ? init.body : "null")).p_ids);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (target.pathname.endsWith("/fm_profiles")) return Promise.resolve(Response.json([{
      ai_consent_version: "ai-v2", ai_consent_at: now, wake_minutes: 390, bedtime_minutes: 1350, display_name: "",
    }]));
    if (target.pathname.endsWith("/fm_memories")) queries.push(target.searchParams);
    const context = target.searchParams.get("context_kind");
    const omit = context === "in.(place,time,way)" || target.searchParams.get("kind") === "eq.short";
    return Promise.resolve(Response.json(omit ? [] : rows));
  });
  return { db, used, queries };
}

it("通話に渡す既知の項目には起床・就寝と出典があり、確認前の推測は読み上げない", async () => {
  const { db, used } = setup(active);
  const result = await contextFor(db, { purpose: "call" });
  expect(result).toMatchObject({ wakeMinutes: 390, bedtimeMinutes: 1350, place: [], time: [], way: [] });
  expect(result.fact.map(item => [item.source, item.body])).toEqual([["call", current.body]]);
  expect(used).toEqual([[current.id]]);
});

it.each(["agent", "decompose"] as const)("%s に渡す前に古い記憶と健康の話を除き、残った行だけを利用済みにする", async purpose => {
  const { db, used } = setup(active);
  const result = await contextFor(db, { purpose, taskIds: [crypto.randomUUID()] });
  expect(result.map(item => item.id)).toEqual([current.id]);
  expect(result[0]).toMatchObject({ basis: "said", source: "call", confirmed_at: old });
  expect(used).toEqual([[current.id]]);
});

it("配置に未確認の時間帯や場所を使わず、確認済みの行だけを利用済みにする", async () => {
  const at = { startMinute: 600, endMinute: 660, weekdays: [7], load: "any" };
  const time = { ...current, context_kind: "time", context: { ...at, stance: "suits" } };
  const avoid = { ...inferred, context_kind: "time", context: { ...at, stance: "avoid" } };
  const place = { ...inferred, id: crypto.randomUUID(), context_kind: "place", context: { place: "home", load: "heavy", stance: "avoid" } };
  const { db, used, queries } = setup([avoid, time, past, place]);
  const result = await contextFor(db, { purpose: "plan" });
  expect(result.time[0]).toMatchObject({ source: "call", id: time.id });
  expect(JSON.stringify(result)).not.toContain(current.body);
  expect(timeBandsFor("2026-12-26", "UTC", result.time).heavy.suits).toHaveLength(1);
  expect({ ids: result.time.map(row => row.id), place: result.place, used, filters: queries.map(q => q.get("confirmed_at")) })
    .toEqual({ ids: [current.id], place: [], used: [[current.id]], filters: ["not.is.null"] });
});

it("文章だけの探索は同意後に本人の記憶を絞り、未確認の文を外へ出さない", async () => {
  const { db, used } = setup(active);
  const result = await contextFor(db, { purpose: "agent", text: "見出し" });
  expect(result.map(item => item.id)).toEqual([current.id]);
  expect(used).toEqual([[current.id]]);
  expect(await contextFor(db, { purpose: "agent", text: "服薬" })).toEqual([]);
  expect(used).toHaveLength(1);
});

it("確認日時で鮮度を見て、直前に使った古い内容を上位へ戻さない", async () => {
  const latest = { ...fact("最近確認した内容"), confirmed_at: now };
  const earlier = { ...fact("以前に確認した内容"), created_at: now, last_used_at: now };
  const { db, used } = setup([earlier, latest]);
  const result = await contextFor(db, { purpose: "agent" });
  expect(result.map(row => row.id)).toEqual([latest.id, earlier.id]);
  expect(used).toEqual([[latest.id, earlier.id]]);
});

it("未承認の推測と場所の好みは、意味の検索の件数にも利用履歴にも含めない", async () => {
  const place = { ...fact("自宅が向く"), context_kind: "place", context: { place: "home", load: "any", stance: "suits" } };
  const { db, used } = setup([place, ...Array.from({ length: 6 }, () => ({ ...inferred, id: crypto.randomUUID() })), current]);
  for (const request of [{}, { taskIds: [crypto.randomUUID()] }]) {
    const rows = await contextFor(db, { purpose: "agent", ...request });
    expect(rows.map(item => item.id)).toEqual([current.id]);
  }
  expect(used).toEqual([[current.id], [current.id]]);
});
