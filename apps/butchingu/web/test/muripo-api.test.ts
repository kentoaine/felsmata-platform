import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../src/api";
import { muripoApi } from "../src/muripo";

vi.mock("../src/api", { spy: true });
const request = vi.mocked(apiRequest);
afterEach(() => request.mockReset());

it("判定・生成の同意はそれぞれの版を送り、取り消しに版は要らない", async () => {
  const path = "/v1/groups/muripo/consents";
  const allowed = { judge: true, generate: true };
  request.mockImplementation(() => Promise.resolve(Response.json(allowed)));
  expect(await muripoApi.consents()).toEqual(allowed);
  await muripoApi.setConsent("judge", true);
  await muripoApi.setConsent("generate", true);
  await muripoApi.setConsent("judge", false);
  expect(request.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    [path, undefined, undefined],
    [path, "PATCH", JSON.stringify({ purpose: "judge", enabled: true, version: "muripo-jev-v1" })],
    [path, "PATCH", JSON.stringify({ purpose: "generate", enabled: true, version: "muripo-sarashina-v1" })],
    [path, "PATCH", JSON.stringify({ purpose: "judge", enabled: false })],
  ]);
});

it("会議のIDと選択肢だけを送り、判定と矛盾する文面や点数を含む応答を拒む", async () => {
  const signal = new AbortController().signal;
  const create = () => muripoApi.draft("a/b", "x?y", "reschedule", "brief", true, signal);
  const row = { decision: "allowed", source: "template", reason: "requested", draft: "日程を変更できますか。" };
  request.mockResolvedValueOnce(Response.json(row));
  expect(await create()).toEqual(row);
  expect(request).toHaveBeenCalledExactlyOnceWith("/v1/groups/a%2Fb/meetings/x%3Fy/muripo/draft", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ kind: "reschedule", tone: "brief", template_only: true }),
  });
  for (const change of [
    { decision: "denied" }, { source: "none" }, { score: 60 }, { source: "sarashina" }, { draft: "" },
    { decision: "unavailable", reason: "judge_unavailable", source: "none" },
  ]) {
    request.mockResolvedValueOnce(Response.json({ ...row, ...change }));
    await expect(create()).rejects.toThrow();
  }
});

it("判定できない理由は種類だけを受け取り、知らない理由や他の判定への付加は拒む", async () => {
  const create = () => muripoApi.draft("g", "m", "decline", "polite", false, new AbortController().signal);
  const base = { decision: "unavailable", reason: "judge_unavailable", source: "none", draft: null };
  for (const cause of [undefined, "no_today_record", "judge_failed"]) {
    const row = cause ? { ...base, cause } : base;
    request.mockResolvedValueOnce(Response.json(row));
    expect(await create()).toEqual(row);
  }
  for (const row of [
    { ...base, cause: "sleep_short" }, { ...base, cause: "no_today_record", today: { level: "low" } },
    { ...base, reason: "needs_judge_consent", cause: "no_today_record" },
  ]) {
    request.mockResolvedValueOnce(Response.json(row));
    await expect(create()).rejects.toThrow();
  }
});
