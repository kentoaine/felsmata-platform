import { afterEach, expect, it, vi } from "vitest";
import { fakeDb, request } from "../groups/group-request";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const updatedAt = "2026-12-11T01:02:03.456789+00:00";
// 日本時間の 04:00 で計画の日が切り替わる（DB の fm_private.group_plan_day と同じ）。
const jstFourOclock = "2026-12-10T19:00:00Z";
const justBefore = "2026-12-10T18:59:59Z";

it("今日の行があれば、日付・段階・点数・更新時刻だけを返し、キャッシュさせない", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(jstFourOclock));
  const db = fakeDb([{ score: 72, level: "steady", updated_at: updatedAt }]);
  const res = await request("GET", "/v1/condition/today");
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ day: "2026-12-11", level: "steady", score: 72, updated_at: updatedAt });
  const [url] = db.mock.calls[0] ?? [];
  expect(url?.pathname).toBe("/rest/v1/fm_condition_daily");
  expect(url?.searchParams.get("day")).toBe("eq.2026-12-11");
  expect(url?.searchParams.get("select")).toBe("score,level,updated_at");
});

it("04:00 より前は前の日の行を読む", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(justBefore));
  const db = fakeDb([]);
  await request("GET", "/v1/condition/today");
  expect(db.mock.calls[0]?.[0].searchParams.get("day")).toBe("eq.2026-12-10");
});

it("記録が無い日は、段階・点数・更新時刻が null", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(jstFourOclock));
  fakeDb([]);
  const res = await request("GET", "/v1/condition/today");
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ day: "2026-12-11", level: null, score: null, updated_at: null });
});

it.each(["infinity", "2026-12-11 01:02"])("更新時刻が ISO の時刻として読めない行は、記録が無い日と同じに返す (%s)", async (bad) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(jstFourOclock));
  fakeDb([{ score: 72, level: "steady", updated_at: bad }]);
  const res = await request("GET", "/v1/condition/today");
  expect(await res.json()).toEqual({ day: "2026-12-11", level: null, score: null, updated_at: null });
});

it("軸の点数・段階や実測値が DB の行に混ざっていても応答に出さない", async () => {
  fakeDb([{ score: 40, level: "low", updated_at: updatedAt, sleep_score: 10, sleep_band: "low", recovery_score: 20, sleep_hours: 5 }]);
  const body = await (await request("GET", "/v1/condition/today")).json();
  expect(Object.keys(body as object).sort()).toEqual(["day", "level", "score", "updated_at"]);
});
