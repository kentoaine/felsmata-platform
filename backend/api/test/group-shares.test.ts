import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { env, fakeDb, request, userId, web } from "./group-request";

const groupId = crypto.randomUUID();
const memberA = crypto.randomUUID();
const memberB = crypto.randomUUID();
const memberC = crypto.randomUUID();
const memberD = crypto.randomUUID();
const base = `/v1/groups/${groupId}`;
const updatedAt = "2026-12-10T01:02:03.456789+00:00";
const none = { level: null, sleep_band: null, schedule_band: null, updated_at: null };
const shared = { state: "shared", level: "steady", sleep_band: "high", schedule_band: "low", updated_at: updatedAt };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function calls(db: ReturnType<typeof fakeDb>) {
  return db.mock.calls.map(([url, init]) => [url.pathname + url.search, init.method, init.body ?? null]);
}

it("グループの今日の段階を範囲ごとの形で返し、キャッシュさせない", async () => {
  const db = fakeDb([
    { user_id: memberA, state: "hidden", ...none },
    { user_id: memberB, state: "waiting", ...none },
    { user_id: memberC, ...shared, sleep_band: null, schedule_band: null },
    { user_id: memberD, ...shared, sleep_band: null },
  ]);
  const res = await request("GET", `${base}/conditions`);
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ members: [
    { user_id: memberA, state: "hidden" },
    { user_id: memberB, state: "waiting" },
    { user_id: memberC, state: "shared", level: "steady", axes: null, updated_at: updatedAt },
    { user_id: memberD, state: "shared", level: "steady", axes: { sleep: null, schedule: "low" }, updated_at: updatedAt },
  ] });
  expect(calls(db)).toEqual([
    ["/rest/v1/rpc/fm_group_condition_shares", "POST", JSON.stringify({ p_group_id: groupId })],
  ]);
});

it.each([
  { user_id: memberA, ...shared, score: 72 },
  { user_id: memberA, ...shared, sleep_score: 60 },
  { user_id: memberA, ...shared, recovery_band: "mid" },
  { user_id: memberA, state: "hidden", ...none, level: "low" },
  { user_id: memberA, state: "waiting", ...none, sleep_band: "mid" },
])("点数・回復の軸・非公開の人の段階が DB から来たら 502 にし、応答に含めない %j", async (row) => {
  fakeDb([row]);
  const res = await request("GET", `${base}/conditions`);
  expect(res.status).toBe(502);
  const body = await res.text();
  expect(JSON.parse(body)).toEqual({ error: "unexpected_data" });
  expect(body).not.toMatch(/score|recovery|low|mid/u);
});

it.each([
  ["GET", `${base}/conditions`, "fm_group_condition_shares"],
  ["PATCH", `${base}/share`, "fm_group_set_share"],
] as const)("DB の拒否 %s %s を 403 で写す", async (method, path, rpc) => {
  fakeDb({ message: groupId }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request(method, path, method === "PATCH" ? { scope: "overall", policy_version: "v1" } : undefined);
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
  expect(log.mock.calls).toEqual([["PostgREST", rpc, 403]]);
});

it("承認していない同意の版での共有の開始（FMC01）を 409 で写し、DB の文言を出さない", async () => {
  fakeDb({ code: "FMC01", message: "consent version not approved", details: null, hint: null }, 400);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("PATCH", `${base}/share`, { scope: "overall", policy_version: "v0" });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "consent_version_not_approved" });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_set_share", 400]]);
});

it.each(["infinity", "0044-03-15T00:00:00+00:00 BC", "not-a-time"])("読めない更新時刻 %s の人だけを waiting にし、他の人は返す", async (time) => {
  fakeDb([{ user_id: memberA, ...shared, updated_at: time }, { user_id: memberB, ...shared }]);
  const res = await request("GET", `${base}/conditions`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ members: [
    { user_id: memberA, state: "waiting" },
    { user_id: memberB, state: "shared", level: "steady", axes: { sleep: "high", schedule: "low" }, updated_at: updatedAt },
  ] });
});

const shareTables = (preferences: readonly object[], memberships: object[] = [{ group_id: groupId }]) =>
  new Map([["fm_group_memberships", memberships], ["fm_group_share_preferences", preferences]]);

function queries(db: ReturnType<typeof fakeDb>) {
  return db.mock.calls.map(([url]) => [url.pathname, Object.fromEntries(url.searchParams)]);
}

const activeGroup = {
  select: "group_id,active_group:fm_group_groups!inner()", status: "eq.active", "active_group.status": "eq.active",
};

it("自分の範囲を本人の行で読み、行が無ければ非公開として返す", async () => {
  const confirmed = { scope: "axes", policy_version: "v1", confirmed_at: updatedAt };
  const own = { group_id: `eq.${groupId}`, user_id: `eq.${userId}` };
  for (const [rows, expected] of [[[confirmed], confirmed], [[], { scope: "hidden", policy_version: null, confirmed_at: null }]] as const) {
    const db = fakeDb(shareTables(rows));
    const res = await request("GET", `${base}/share`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(expected);
    expect(queries(db)).toEqual([
      ["/rest/v1/fm_group_memberships", { ...activeGroup, ...own }],
      ["/rest/v1/fm_group_share_preferences", { select: "scope,policy_version,confirmed_at", ...own }],
    ]);
  }
});

it("active なメンバーでないグループ・停止したグループ（所属が active のまま残る）の自分の範囲は 403 にする", async () => {
  fakeDb(shareTables([], []));
  const res = await request("GET", `${base}/share`);
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
});

it("タブだけの版のように DB に入りうる版は、読み戻しで 502 にしない", async () => {
  const confirmed = { scope: "overall", policy_version: "\t", confirmed_at: updatedAt };
  fakeDb(shareTables([confirmed]));
  const res = await request("GET", `${base}/share`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(confirmed);
});

it.each([
  [{ scope: "overall", policy_version: "v1" }, { p_scope: "overall", p_policy_version: "v1" }],
  [{ scope: "axes", policy_version: "2026-12" }, { p_scope: "axes", p_policy_version: "2026-12" }],
  [{ scope: "hidden" }, { p_scope: "hidden", p_policy_version: null }],
])("範囲の変更 %j は受け取った版をそのまま関数に渡す", async (body, args) => {
  const db = fakeDb(null, 204);
  const res = await request("PATCH", `${base}/share`, body);
  expect(res.status).toBe(204);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(calls(db)).toEqual([
    ["/rest/v1/rpc/fm_group_set_share", "POST", JSON.stringify({ p_group_id: groupId, ...args })],
  ]);
});

it.each([
  { scope: "public", policy_version: "v1" }, { scope: "overall" }, { scope: "axes", policy_version: "" },
  { scope: "overall", policy_version: "v".repeat(257) },
  { scope: "hidden", policy_version: "v1" }, { scope: "overall", policy_version: "v1", user_id: memberA }, {},
])("不正な範囲 %j は 400 で DB に届かない", async (body) => {
  const db = fakeDb();
  const res = await request("PATCH", `${base}/share`, body);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid_input" });
  expect(db).not.toHaveBeenCalled();
});

it("グループ ID が UUID でなければ 400 で DB に届かない", async () => {
  const db = fakeDb();
  for (const path of ["/v1/groups/not-a-uuid/conditions", "/v1/groups/not-a-uuid/share"]) {
    expect((await request("GET", path)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
});

it("/shares は /:groupId に食われず、自分の active な全グループの範囲を返し、行の無いグループは非公開にする", async () => {
  const joined = crypto.randomUUID();
  const share = { group_id: groupId, scope: "overall", policy_version: "v1", confirmed_at: updatedAt };
  const db = fakeDb(shareTables([share], [{ group_id: groupId }, { group_id: joined }]));
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ shares: [
    share, { group_id: joined, scope: "hidden", policy_version: null, confirmed_at: null },
  ] });
  const own = { user_id: `eq.${userId}` };
  expect(queries(db)).toEqual([
    ["/rest/v1/fm_group_memberships", { ...activeGroup, ...own, order: "group_id", limit: "1000" }],
    ["/rest/v1/fm_group_share_preferences", { select: "group_id,scope,policy_version,confirmed_at", ...own, limit: "1000" }],
  ]);
});

it("停止したグループ（所属が active のまま残る）は自分の範囲の一覧に出さない", async () => {
  fakeDb(shareTables([], []));
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ shares: [] });
});

const hiddenRow = () => ({ group_id: crypto.randomUUID(), scope: "hidden", policy_version: null, confirmed_at: null });
it.each([
  ["所属", [], Array.from({ length: 1000 }, () => ({ group_id: crypto.randomUUID() }))],
  ["範囲", Array.from({ length: 1000 }, hiddenRow), []],
])("%sの行が行数の上限に達したら、切れた一覧を組み合わせずに 502 にする", async (_, preferences, memberships) => {
  fakeDb(shareTables(preferences, memberships));
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: "database_error" });
});

it("自分の範囲の一覧に余分な列が来たら 502 にする", async () => {
  fakeDb(shareTables([{ group_id: groupId, scope: "overall", policy_version: "v1", confirmed_at: updatedAt, user_id: memberA }]));
  expect((await request("GET", "/v1/groups/shares")).status).toBe(502);
});

it("すべて非公開にする操作は引数なしで関数を呼ぶ", async () => {
  const db = fakeDb(null, 204);
  const res = await request("POST", "/v1/groups/shares/hide-all");
  expect(res.status).toBe(204);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(calls(db)).toEqual([["/rest/v1/rpc/fm_group_hide_all_shares", "POST", JSON.stringify({})]]);
});

it("許可した WEB の Origin からの範囲の PATCH のプリフライトが通る", async () => {
  const res = await app.request(`${base}/share`, { method: "OPTIONS", headers: {
    Origin: web, "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization,content-type",
  } }, { ...env, BUTCHINGU_WEB_ORIGINS: web });
  expect(res.status).toBe(204);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(res.headers.get("Access-Control-Allow-Methods")).toContain("PATCH");
});
