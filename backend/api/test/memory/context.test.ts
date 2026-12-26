import { afterEach, expect, it, vi } from "vitest";
import { fakeDb, request } from "../groups/group-request";

afterEach(() => { vi.unstubAllGlobals(); });

const evening = { weekdays: [3, 5], startMinute: 1080, endMinute: 1320 };
const morning = {
  contextKind: "time", context: { startMinute: 300, endMinute: 660, weekdays: null, stance: "suits", load: "heavy" },
} as const;

type Row = Record<string, unknown> & { id: string };
function row(overrides: object = {}): Row {
  return {
    id: crypto.randomUUID(), user_id: crypto.randomUUID(), kind: "routine", statement: "火・木の夜はバイト", basis: "user_said",
    evidence: "火曜と木曜はバイト", source: "mcp", source_label: "普段の AI", structured: evening, status: "pending",
    memory_id: crypto.randomUUID(), expires_at: null, created_at: "2026-12-23T09:00:00+09:00", ...overrides,
  };
}

function saved(items: Row[], reply?: Row) {
  const db = fakeDb(new Map<string, unknown>([["fm_context_items", items], ["rpc/fm_reply_context", reply ?? null]]));
  const replies = () => db.mock.calls.filter(([url]) => url.pathname.endsWith("/rpc/fm_reply_context"))
    .map(([, init]) => JSON.parse(typeof init.body === "string" ? init.body : "null") as unknown);
  return { db, replies };
}

it("確認待ちと受理したものを分けて返し、終わった予定と却下したものは取りに行かない", async () => {
  const pending = row();
  const accepted = row({ kind: "preference", statement: "朝に集中しやすい", structured: morning, status: "accepted" });
  const { db } = saved([pending, accepted]);
  const response = await request("GET", "/v1/context");
  expect(response.status).toBe(200);
  const shown = {
    basis: "user_said", evidence: "火曜と木曜はバイト", source: "mcp", sourceLabel: "普段の AI", expiresAt: null,
  };
  expect(await response.json()).toEqual({
    pending: [{ ...shown, id: pending.id, kind: "routine", statement: "火・木の夜はバイト", structured: evening, status: "pending" }],
    accepted: [{ ...shown, id: accepted.id, kind: "preference", statement: "朝に集中しやすい", structured: morning, status: "accepted" }],
  });
  const query = db.mock.calls[0]?.[0].searchParams;
  expect(query?.get("status")).toBe("in.(pending,accepted)");
  expect(query?.get("or")).toMatch(/^\(expires_at\.is\.null,expires_at\.gt\."\d{4}-.+Z"\)$/);
});

it("受理すると、端末が生活の時間帯に入れられる形を返す", async () => {
  const item = row();
  const { replies } = saved([item], { ...item, status: "accepted" });
  const response = await request("POST", `/v1/context/${item.id}/reply`, { accept: true });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: item.id, kind: "routine", structured: evening, status: "accepted" });
  expect(replies()).toEqual([{ p_id: item.id, p_accept: true, p_structured: null }]);
});

it("本人が直した時刻を、種類に合う形のときだけ受け取る", async () => {
  const item = row({ kind: "commitment", statement: "面談", structured: null });
  const fixed = { start: "2026-12-25T18:00:00+09:00", end: null };
  const stored = { start: "2026-12-25T09:00:00.000Z", end: null };
  const { replies } = saved([item], { ...item, structured: stored, status: "accepted" });
  expect((await request("POST", `/v1/context/${item.id}/reply`, { accept: true, structured: evening })).status).toBe(400);
  const reversed = { start: "2026-12-25T18:00:00+09:00", end: "2026-12-25T17:00:00+09:00" };
  expect((await request("POST", `/v1/context/${item.id}/reply`, { accept: true, structured: reversed })).status).toBe(400);
  expect(replies()).toEqual([]);
  expect((await request("POST", `/v1/context/${item.id}/reply`, { accept: true, structured: fixed })).status).toBe(200);
  expect(replies()).toEqual([{ p_id: item.id, p_accept: true, p_structured: stored }]);
});

it("時刻が分からない予定は、時刻を添えるまで受理しない", async () => {
  const item = row({ structured: null });
  const { replies } = saved([item]);
  const response = await request("POST", `/v1/context/${item.id}/reply`, { accept: true });
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "structured_required" });
  expect(replies()).toEqual([]);
});

it("時刻が無いままでも却下でき、無い項目と形の違う返事は拒む", async () => {
  const item = row({ structured: null });
  const { replies } = saved([item], { ...item, evidence: null, status: "rejected" });
  const response = await request("POST", `/v1/context/${item.id}/reply`, { accept: false });
  expect(await response.json()).toMatchObject({ status: "rejected", evidence: null });
  expect(replies()).toHaveLength(1);
  expect((await request("POST", `/v1/context/${item.id}/reply`, {})).status).toBe(400);
  saved([]);
  const missing = await request("POST", `/v1/context/${crypto.randomUUID()}/reply`, { accept: true });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: "context_not_found" });
});

it("変更前の文と提案を既存の表示欄に載せ、確認後は決定した本文を返す", async () => {
  const change = { target: "memory", id: crypto.randomUUID(), before: "夜に集中しやすい", relation: "contradicts" };
  const proposed = "朝に集中しやすい";
  const pending = row({ kind: "preference", statement: proposed, structured: morning, source: "call", replacement: change,
    confidence: 82, observed_at: "2026-10-01T00:00:00Z" });
  saved([pending], { ...pending, status: "accepted" });
  const query = "前は「夜に集中しやすい」と聞きました。今は「朝に集中しやすい」ですか？";
  expect(await (await request("GET", "/v1/context")).json()).toMatchObject({ pending: [{
    statement: query, question: query, proposedStatement: proposed, replacement: change,
    source: "call", observedAt: "2026-10-01T00:00:00Z", confidence: 82,
  }] });
  const reply = await request("POST", `/v1/context/${pending.id}/reply`, { accept: true });
  expect(await reply.json()).toMatchObject({ statement: proposed, status: "accepted", replacement: change });
});

it("生活の枠の名前に確認の質問文を混ぜず、置換対象を端末に渡す", async () => {
  const change = { target: "context", id: crypto.randomUUID(), before: "火曜の夜はバイト", relation: "refines" };
  const item = row({ replacement: change, source: "answer" });
  saved([item], { ...item, status: "accepted" });
  const reply = await request("POST", `/v1/context/${item.id}/reply`, { accept: true });
  expect(await reply.json()).toMatchObject({ statement: item.statement, structured: evening, replacement: change });
});
