import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { env, fakeDb, request, userId, web } from "./group-request";

const group = crypto.randomUUID();
const meeting = crypto.randomUUID();
const path = `/v1/groups/${group}/meetings/${meeting}/muripo/draft`;
const rpc = "rpc/fm_group_muripo_context";
const jev = "https://api.typesafe.ai/v1/systemone";
const sarashina = "https://api.sarashina.ai/v1/chat/completions";
const bindings = {
  TYPESAFE_API_KEY: "fixture", SARASHINA_API_KEY: "fixture", MURIPO_SARASHINA_ENABLED: "true", BUTCHINGU_WEB_ORIGINS: web,
};
const now = Date.parse("2026-12-19T09:00:00+09:00");
const row = {
  title: "資料の確認", start_at: "2026-12-20T00:30:00Z", end_at: "2026-12-20T01:15:00Z", participant_count: 3,
  muripo_judge_version: "muripo-jev-v1", muripo_judge_at: "2026-12-18T07:00:00Z",
  muripo_generate_version: "muripo-sarashina-v1", muripo_generate_at: "2026-12-18T07:01:00Z",
  today: { level: "low", sleep: "mid", schedule: "low" }, baseline: [{ level: "good", sleep: "high" }, { level: "steady" }],
};
const noGenerate = { muripo_generate_version: null, muripo_generate_at: null };
const noJudge = { muripo_judge_version: null, muripo_judge_at: null };
const none = { source: "none", draft: null };
const unavailable = { ...none, decision: "unavailable", reason: "judge_unavailable", cause: "judge_failed" };
const noRecord = { ...unavailable, cause: "no_today_record" };
const denied = { ...none, decision: "denied", reason: "denied" };
const needsGeneration = { ...none, decision: "allowed", reason: "needs_generate_consent" };
const fallback = { decision: "allowed", source: "template", draft: "「資料の確認」は欠席いたします。よろしくお願いいたします。" };
const message = "お疲れさまです。「{{meeting}}」は欠席いたします。";
const yes = { type: "choice", choice: "yes", probabilities: { yes: 0.95, no: 0.05 }, confidence: 0.9 };
const no = { ...yes, choice: "no", probabilities: { yes: 0.05, no: 0.95 } };
const judge = (allow_generate: object = yes, decline_reasonable: object = yes) =>
  Response.json({ model: "jev-1.13.0", answers: { allow_generate, decline_reasonable } });
const generate = (content = message) => Response.json({
  model: "sarashina3.2-mini-thinking", choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
});

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function simulate(change: object = {}) {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const data = new Map([[rpc, [{ ...row, ...change }]]]);
  const db = fakeDb(data);
  const original = globalThis.fetch;
  const upstream = vi.fn((url: string, init: RequestInit) => {
    assert(typeof init.body === "string");
    return Promise.resolve(url === jev ? judge() : generate());
  });
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    return url.origin === env.SUPABASE_URL ? original(url, init) : upstream(url.href, init);
  });
  return { db, upstream, log, replace: (changes: object) => data.set(rpc, [{ ...row, ...changes }]) };
}
const post = (body: object = {}, override: object = {}) =>
  request("POST", path, body, { bindings: { ...bindings, ...override }, origin: web });

it("未認証でも下書きと同意の応答をキャッシュさせない", async () => {
  const db = fakeDb();
  for (const [endpoint, method] of [[path, "POST"], ["/v1/groups/muripo/consents", "GET"]] as const) {
    const res = await app.request(endpoint, { method }, env);
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  }
  expect(db).not.toHaveBeenCalled();
});

it("会議をIDで読み、Jev の2問に段階と時刻・長さ・人数、Sarashina に種類・調子だけを渡す", async () => {
  const { db, upstream, log } = simulate();
  const res = await post();
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(await res.json()).toEqual({
    decision: "allowed", source: "sarashina", reason: "ready", draft: "お疲れさまです。「資料の確認」は欠席いたします。",
  });
  expect(db).toHaveBeenCalledTimes(3);
  for (const [url, init] of db.mock.calls) {
    expect(url.pathname).toBe("/rest/v1/" + rpc);
    expect(init.body).toBe(JSON.stringify({ p_group_id: group, p_meeting_id: meeting }));
  }
  expect(upstream.mock.calls.map(([url]) => url)).toEqual([jev, sarashina]);
  for (const [url, init] of upstream.mock.calls) {
    expect(init.redirect).toBe("error");
    assert(typeof init.body === "string");
    for (const secret of [group, meeting, userId, row.title, "2026-", "score", "recovery", "user_id", "name", "email", "http", "fixture"]) {
      expect(init.body).not.toContain(secret);
    }
    const body: unknown = JSON.parse(init.body);
    if (url === jev) {
      expect(body).toEqual(expect.objectContaining({
        state: { today: row.today, baseline: row.baseline, meeting: { start: "09:30", minutes: 45, participants: 3 } },
      }));
      expect(body).toHaveProperty("questions.allow_generate.type", "choice");
      expect(body).toHaveProperty("questions.decline_reasonable.type", "choice");
    } else {
      expect(body).toHaveProperty("messages.1.content", JSON.stringify({ kind: "decline", tone: "polite" }));
      expect(init.body).not.toMatch(/09:30|45|level|sleep|schedule"|participants|baseline|decline_reasonable/u);
    }
  }
  expect(log).not.toHaveBeenCalled();
});

for (const allowed of [true, false]) for (const consent of [true, false]) for (const key of [true, false]) {
  it.each(["success", "failure", "timeout", "invalid"])(`判定${String(allowed)}・同意${String(consent)}・鍵${String(key)} で生成 %s`, async result => {
    const { upstream, log } = simulate(consent ? {} : noGenerate);
    upstream.mockResolvedValueOnce(judge(yes, allowed ? yes : no));
    if (result === "failure") upstream.mockResolvedValueOnce(new Response("private", { status: 429 }));
    if (result === "timeout") upstream.mockRejectedValueOnce(new DOMException("private", "TimeoutError"));
    if (result === "invalid") upstream.mockResolvedValueOnce(generate("体調の説明" + message));
    const res = await post({}, { SARASHINA_API_KEY: key ? "fixture" : "" });
    const body = await res.json();
    expect(upstream).toHaveBeenCalledTimes(allowed && consent && key ? 2 : 1);
    if (!allowed) expect(body).toEqual(denied);
    else if (!consent) expect(body).toEqual(needsGeneration);
    else if (!key) expect(body).toEqual({ ...fallback, reason: "not_configured" });
    else if (result === "success") expect(body).toMatchObject({ source: "sarashina", decision: "allowed" });
    else expect(body).toEqual({ ...fallback, reason: "generation_failed" });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|体調|資料の確認|low|fixture/u);
  });
}

it("ひな形の指定と生成停止中も、両方の判断が許す場合だけ作る", async () => {
  const { upstream } = simulate(noGenerate);
  for (const answer of [judge(no, yes), judge(yes, no), judge(no, no)]) {
    upstream.mockResolvedValueOnce(answer);
    expect(await (await post({ template_only: true })).json()).toEqual(denied);
  }
  expect(await (await post({ template_only: true, kind: "async", tone: "brief" })).json()).toEqual({
    decision: "allowed", source: "template", reason: "requested", draft: "「資料の確認」には非同期で参加できますか。",
  });
  expect(await (await post({}, { MURIPO_SARASHINA_ENABLED: "false" })).json()).toEqual({ ...fallback, reason: "disabled" });
  expect(upstream.mock.calls.map(([url]) => url)).toEqual(Array<string>(5).fill(jev));
});

it("生成の同意と鍵があっても、明示的に有効にするまでは Jev の判定だけを使う", async () => {
  const { upstream } = simulate();
  for (const enabled of [undefined, "false", "1"]) {
    const res = await post({}, { MURIPO_SARASHINA_ENABLED: enabled });
    expect(await res.json()).toEqual({ ...fallback, reason: "disabled" });
  }
  expect(upstream.mock.calls.map(([url]) => url)).toEqual([jev, jev, jev]);
});

it("初日の総合だけの記録に、過去や軸を補わない。題名の記号はひな形にも下書きにも差し込まない", async () => {
  const { upstream, log } = simulate({ baseline: [], today: { level: "steady" }, title: "連絡＠全員" });
  for (const template_only of [true, false]) {
    const res = await post({ template_only });
    expect(await res.json()).toMatchObject({
      source: template_only ? "template" : "sarashina",
      draft: template_only ? "「会議」は欠席いたします。よろしくお願いいたします。" : "お疲れさまです。「会議」は欠席いたします。",
    });
  }
  expect(upstream.mock.calls.map(([url]) => url)).toEqual([jev, jev, sarashina]);
  for (const [url, init] of upstream.mock.calls) {
    assert(typeof init.body === "string");
    expect(init.body).not.toContain("連絡＠全員");
    if (url === jev) expect(JSON.parse(init.body)).toHaveProperty("state", {
      baseline: [], today: { level: "steady" }, meeting: { start: "09:30", minutes: 45, participants: 3 },
    });
  }
  expect(log).not.toHaveBeenCalled();
});

it("同意後に入口から判定し直し、今度は許さなければ作らない", async () => {
  const { upstream, replace } = simulate(noGenerate);
  expect(await (await post()).json()).toEqual(needsGeneration);
  replace({});
  upstream.mockResolvedValueOnce(judge(no));
  expect(await (await post()).json()).toEqual(denied);
  expect(upstream.mock.calls.map(([url]) => url)).toEqual([jev, jev]);
});

it("Jev の同意・鍵・今日の記録がなければ外部に送らず、ひな形も出さない", async () => {
  for (const change of [noJudge, { muripo_judge_version: "ai-v2" }, { today: null }, {}]) {
    const { upstream } = simulate(change);
    const res = await post({ template_only: true }, Object.keys(change).length ? {} : { TYPESAFE_API_KEY: "" });
    const expected = "muripo_judge_version" in change ? { ...none, decision: "unavailable", reason: "needs_judge_consent" }
      : "today" in change ? noRecord : unavailable;
    expect(await res.json()).toEqual(expected);
    expect(upstream).not.toHaveBeenCalled();
  }
});

it("Jev の低い確かさ、確率不正、回答の過不足、失敗や時間切れは再試行しない", async () => {
  const { upstream } = simulate();
  for (const reply of [
    judge({ ...yes, confidence: 0.6, probabilities: { yes: 0.8, no: 0.2 } }),
    judge(yes, { ...yes, probabilities: { yes: 0.95, no: 0.8 } }),
    Response.json({ model: "jev-1.13.0", answers: { allow_generate: yes } }),
    Response.json({ model: "jev-1.13.0", answers: { allow_generate: yes, decline_reasonable: yes, extra: yes } }),
    new Response("private", { status: 429 }), new Response("private", { status: 503 }), null,
  ]) {
    upstream.mockClear();
    if (reply) upstream.mockResolvedValueOnce(reply);
    else upstream.mockRejectedValueOnce(new DOMException("private", "TimeoutError"));
    expect(await (await post()).json()).toEqual(unavailable);
    expect(upstream).toHaveBeenCalledOnce();
  }
});

it.each([noJudge, noGenerate, { today: { level: "low" } }, { participant_count: 4 }, { muripo_judge_at: row.muripo_generate_at }])(
  "Jev の応答待ちに同意や材料が変われば生成もひな形も止める %#", async change => {
    const { upstream, replace } = simulate();
    let finish: ((reply: Response) => void) | undefined;
    upstream.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    const res = post();
    await vi.waitFor(() => { expect(upstream).toHaveBeenCalledOnce(); });
    replace(change);
    assert(finish);
    finish(judge());
    expect(await (await res).json()).toEqual({ ...none, decision: "unavailable", reason: "changed" });
    expect(upstream).toHaveBeenCalledOnce();
  });

it("Sarashina の応答待ちの取り消しも反映する", async () => {
  const { upstream, replace } = simulate();
  upstream.mockResolvedValueOnce(judge()).mockImplementationOnce(() => {
    replace(noGenerate);
    return Promise.resolve(generate());
  });
  expect(await (await post()).json()).toEqual({ ...none, decision: "unavailable", reason: "changed" });
});

it("Jev を待つ間に生成の同意が180日を迎えれば、保存値に変更がなくても止める", async () => {
  const { upstream } = simulate({ muripo_generate_at: new Date(now - 180 * 86_400_000 + 1).toISOString() });
  upstream.mockImplementationOnce(() => {
    vi.mocked(Date.now).mockReturnValue(now + 1);
    return Promise.resolve(judge());
  });
  expect(await (await post()).json()).toEqual({ ...none, decision: "unavailable", reason: "changed" });
  expect(upstream).toHaveBeenCalledOnce();
});

it("会議の終了後には生成へ進めない", async () => {
  const { upstream } = simulate();
  upstream.mockImplementationOnce(() => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(row.end_at));
    return Promise.resolve(judge());
  });
  const res = await post();
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "meeting_ended" });
  expect(upstream).toHaveBeenCalledOnce();
});

it("不正なID・種類・調子・ブラウザからの判定や自由記述を拒否する", async () => {
  const { db, upstream } = simulate();
  for (const bad of [{ kind: "other" }, { tone: "friendly" }, { allowed: true }, { title: row.title }, { draft: "自由記述" }]) {
    expect((await post(bad)).status).toBe(400);
  }
  expect((await request("POST", path.replace(meeting, "other"), {})).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});

it("権限なし、会議なし、終了時刻以降、段階への点数混入は拒否する", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [data, status, expected] of [
    [{ message: "private" }, 403, 403], [[], 200, 404], [[{ ...row, end_at: new Date(now).toISOString() }], 200, 409],
    [[{ ...row, baseline: [{ level: "low", score: 40 }] }], 200, 502],
    [[{ ...row, today: { level: "good", recovery: "high" } }], 200, 502],
  ] as const) {
    const db = fakeDb(data, status);
    const res = await post();
    expect(res.status).toBe(expected);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).not.toMatch(/private|score|low|high/u);
    expect(db).toHaveBeenCalledOnce();
  }
});

it("会議とチームをまたいで本人ごとに制限する", async () => {
  const { db, upstream } = simulate();
  const limit = vi.fn(() => Promise.resolve({ success: false }));
  const res = await post({}, { GROUP_LIMITER: { limit } });
  expect(res.status).toBe(429);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(limit).toHaveBeenCalledExactlyOnceWith({ key: `muripo:${userId}` });
  expect(db).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});
