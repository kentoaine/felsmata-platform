import { afterEach, expect, it, vi } from "vitest";
import { profileRow } from "../src/models";
import { AI_CONSENT_VERSION, hasAIConsent } from "../src/routes/profile";
import { fakeDb, request, userId } from "./group-request";

afterEach(() => { vi.unstubAllGlobals(); });

const consent = { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: "2026-12-15T10:01:00+09:00" };
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

it("今の版と同意時刻が揃ったときだけ許可する", () => {
  expect(hasAIConsent({})).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_at: null })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_at: "infinity" })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v1" })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v2" })).toBe(true);
});

it.each([undefined, "ai-v1", "old"])("版が違う同意は保存しない (%s)", async (version) => {
  const db = fakeDb();
  const response = await request("PUT", "/v1/me", { aiConsent: { enabled: true, version } });
  expect(response.status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("本人だけの同意を記録し、別の設定では変えず、版なしでも取り消せる", async () => {
  const db = fakeDb();
  let row = profile;
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_categories")) return Response.json([]);
    if (init.method === "PATCH") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      if (typeof init.body !== "string") throw new Error("missing_patch");
      row = { ...row, ...JSON.parse(init.body) as object };
    }
    return Response.json([row]);
  });
  const save = (aiConsent: object) => request("PUT", "/v1/me", { aiConsent });
  const granted = await save({ enabled: true, version: AI_CONSENT_VERSION });
  expect(granted.status).toBe(200);
  expect(hasAIConsent(profileRow.parse(row))).toBe(true);
  await request("PUT", "/v1/me", { wakeMinutes: 480 });
  expect(await (await request("GET", "/v1/me")).json()).toMatchObject({
    profile: { ai_consent_version: AI_CONSENT_VERSION, wake_minutes: 480 },
  });
  const revoked = await save({ enabled: false });
  expect(await revoked.json()).toMatchObject({ profile: { ai_consent_version: null, ai_consent_at: null } });
});
