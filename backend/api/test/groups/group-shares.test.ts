import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import { env, fakeDb, request, web } from "./group-request";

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

it("承認した版が許さない範囲（FMC02）を 409 share_scope_not_allowed で写し、DB の文言を出さない", async () => {
  fakeDb({ code: "FMC02", message: "share scope not allowed by the consent version", details: null, hint: null }, 400);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("PATCH", `${base}/share`, { scope: "axes", policy_version: "v1" });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "share_scope_not_allowed" });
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

const hiddenShare = { scope: "hidden", policy_version: null, confirmed_at: null, consent_current: true };
const emojiVersion = (length: number) => "😀".repeat(length);

it.each([
  ["共有中", { scope: "axes", policy_version: "v1", confirmed_at: updatedAt, consent_current: true }],
  ["版が取り下げられて、もう一度同意が要る", { scope: "axes", policy_version: "v1", confirmed_at: updatedAt, consent_current: false }],
  ["非公開", hiddenShare],
])("自分の範囲（%s）を本人の関数で読み、同意が今も有効かを返す", async (_, share) => {
  const db = fakeDb([{ group_id: groupId, ...share }]);
  const res = await request("GET", `${base}/share`);
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual(share);
  expect(calls(db)).toEqual([
    ["/rest/v1/rpc/fm_group_my_shares", "POST", JSON.stringify({ p_group_id: groupId })],
  ]);
});

it("active なメンバーでないグループ・停止したグループ（関数が 0 行を返す）の自分の範囲は 403 にする", async () => {
  fakeDb([]);
  const res = await request("GET", `${base}/share`);
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
});

it.each([
  ["タブだけの版のように DB に入りうる版", "\t"],
  ["絵文字 256 文字の版（UTF-16 では 512 単位）", emojiVersion(256)],
])("%sは、読み戻しで 502 にしない", async (_, version) => {
  const confirmed = { scope: "overall", policy_version: version, confirmed_at: updatedAt, consent_current: true };
  fakeDb([{ group_id: groupId, ...confirmed }]);
  const res = await request("GET", `${base}/share`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(confirmed);
});

it.each([
  { group_id: groupId, scope: "overall", policy_version: "v1", confirmed_at: updatedAt },
  { group_id: groupId, scope: "overall", policy_version: "v1", confirmed_at: updatedAt, consent_current: "false" },
  { group_id: groupId, ...hiddenShare, user_id: memberA },
])("自分の範囲の行の形が違えば 502 にする %j", async (row) => {
  fakeDb([row]);
  expect((await request("GET", `${base}/share`)).status).toBe(502);
});

it("自分の範囲の関数が 2 行以上を返したら 502 にする", async () => {
  fakeDb([{ group_id: groupId, ...hiddenShare }, { group_id: groupId, ...hiddenShare }]);
  expect((await request("GET", `${base}/share`)).status).toBe(502);
});

it.each([
  [{ scope: "overall", policy_version: "v1" }, { p_scope: "overall", p_policy_version: "v1" }],
  [{ scope: "axes", policy_version: "2026-12" }, { p_scope: "axes", p_policy_version: "2026-12" }],
  [{ scope: "hidden" }, { p_scope: "hidden", p_policy_version: null }],
  [{ scope: "overall", policy_version: emojiVersion(256) }, { p_scope: "overall", p_policy_version: emojiVersion(256) }],
  [{ scope: "overall", policy_version: "v".repeat(256) }, { p_scope: "overall", p_policy_version: "v".repeat(256) }],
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
  { scope: "overall", policy_version: "v".repeat(257) }, { scope: "overall", policy_version: emojiVersion(257) },
  { scope: "overall", policy_version: 1 }, { scope: "hidden", policy_version: "v1" }, { scope: "overall", policy_version: "v1", user_id: memberA }, {},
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

it("/shares は /:groupId に食われず、本人の関数が返す全グループの範囲と同意が今も有効かをそのまま返す", async () => {
  const shares = [
    { group_id: groupId, scope: "overall", policy_version: "v1", confirmed_at: updatedAt, consent_current: true },
    { group_id: memberA, scope: "axes", policy_version: "v0", confirmed_at: updatedAt, consent_current: false },
    { group_id: memberB, ...hiddenShare },
  ];
  const db = fakeDb(shares);
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ shares });
  expect(calls(db)).toEqual([["/rest/v1/rpc/fm_group_my_shares", "POST", JSON.stringify({ p_group_id: null })]]);
});

it("所属が無い・停止したグループだけ（関数が 0 行を返す）なら、自分の範囲の一覧は空にする", async () => {
  fakeDb([]);
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ shares: [] });
});

it("一覧が行数の上限（1000）に達したら、切れた一覧として 502 にする", async () => {
  fakeDb(Array.from({ length: 1000 }, () => ({ group_id: crypto.randomUUID(), ...hiddenShare })));
  const res = await request("GET", "/v1/groups/shares");
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: "database_error" });
});

it("自分の範囲の一覧に余分な列が来たら 502 にする", async () => {
  fakeDb([{ group_id: groupId, ...hiddenShare, user_id: memberA }]);
  expect((await request("GET", "/v1/groups/shares")).status).toBe(502);
});

it.each([
  ["GET", "/v1/groups/shares"], ["GET", `${base}/share`],
] as const)("本人の範囲の関数の拒否 %s %s を 403 で写す", async (method, path) => {
  fakeDb({ message: "insufficient_privilege" }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request(method, path);
  expect(res.status).toBe(403);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_my_shares", 403]]);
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
