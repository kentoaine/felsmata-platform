import { afterEach, expect, it, vi } from "vitest";
import { fakeDb, request, userId, web } from "./group-request";

const path = "/v1/groups/muripo/consents";
const now = Date.parse("2026-12-19T09:30:00+09:00");
const at = new Date(now).toISOString();
const row = {
  muripo_judge_version: "muripo-jev-v1", muripo_judge_at: at,
  muripo_generate_version: "muripo-sarashina-v1", muripo_generate_at: at,
};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("初期は両方とも未許可。本人の無理ぽ用の列だけを読む", async () => {
  const db = fakeDb([]);
  const res = await request("GET", path, undefined, { origin: web, bindings: { BUTCHINGU_WEB_ORIGINS: web } });
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ judge: false, generate: false });
  expect(db.mock.calls.map(([url]) => url.pathname + url.search)).toEqual([
    "/rest/v1/fm_profiles?select=" + Object.keys(row).join(","),
  ]);
});

it.each(["judge", "generate"] as const)("%s だけを本人の行で許可・取り消しする", async purpose => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  const db = fakeDb([row]);
  const version = row[`muripo_${purpose}_version`];
  const grant = await request("PATCH", path, { purpose, enabled: true, version });
  expect(grant.headers.get("Cache-Control")).toBe("no-store");
  expect(await grant.json()).toEqual({ judge: true, generate: true });
  const revoke = await request("PATCH", path, { purpose, enabled: false });
  expect(revoke.status).toBe(200);
  expect(db.mock.calls.map(([url, init]) => [url.pathname, url.searchParams.get("on_conflict"), init.body])).toEqual(
    [true, false].map(enabled => ["/rest/v1/fm_profiles", "user_id", JSON.stringify({
      user_id: userId, [`muripo_${purpose}_version`]: enabled ? version : null, [`muripo_${purpose}_at`]: enabled ? at : null,
    })]));
});

it("版違い・期限切れ・未来・取り消しは送信を許さず、もう一方の同意に影響しない", async () => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  for (const change of [
    { muripo_judge_version: "ai-v2" }, { muripo_judge_at: "infinity" }, { muripo_judge_at: null },
    { muripo_judge_at: new Date(now + 1).toISOString() },
    { muripo_judge_at: new Date(now - 180 * 86_400_000).toISOString() },
  ]) {
    fakeDb([{ ...row, ...change }]);
    expect(await (await request("GET", path)).json()).toEqual({ judge: false, generate: true });
  }
});

it("別目的の版・版省略・他人の指定は保存しない", async () => {
  const db = fakeDb();
  for (const input of [
    { purpose: "judge", enabled: true }, { purpose: "judge", enabled: true, version: "ai-v2" },
    { purpose: "generate", enabled: true, version: row.muripo_judge_version },
    { purpose: "judge", enabled: false, user_id: crypto.randomUUID() },
  ]) expect((await request("PATCH", path, input)).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});
