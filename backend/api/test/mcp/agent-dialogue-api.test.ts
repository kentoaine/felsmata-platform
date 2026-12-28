import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import * as ai from "../../src/ai/openai";
import { env as ringEnv, rules, scheduler, start } from "../calls/scheduling/ring-support";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { env, fakeDb, request, userId } from "../groups/group-request";

const id = crypto.randomUUID();
const item = crypto.randomUUID();
const connectionId = crypto.randomUUID();
const path = "/v1/mcp/introductions";
const url = path + "/" + id;
const consent = [{ ai_consent_version: "ai-v2", ai_consent_at: "2026-12-20T06:00:00Z" }];
const waiting = {
  id, phase: "waiting", expires_at: "2027-01-05T08:30:00+09:00", client: "codex", source_label: "Codex", turns: [],
};
const pending = {
  id: item, text: "架空氏と図を確認する", basis: "user_said", evidence: "共同作業のメモ", due_on: null,
  answer: "pending", masked: false, created_task: null,
};
const masked = "＊＊＊と図を確認する";
const asked = { question: "rhythm", ask: "集中しやすい時間帯は？", state: "asked", items: [] };
const turn = { question: "tasks", ask: "やることは？", state: "answered", items: [pending] };
const talking = { ...waiting, phase: "talking", turns: [turn, asked] };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function sent(db: ReturnType<typeof fakeDb>, rpc: string) {
  return db.mock.calls.filter(([u]) => u.pathname.endsWith("/" + rpc))
    .map(([, init]) => JSON.parse(typeof init.body === "string" ? init.body : "null") as unknown);
}

it("本人の認証なしに発行、開始、読み出し、判断、閉じる操作、読み上げはできない", async () => {
  const db = fakeDb();
  for (const [method, route] of [["POST", "/v1/mcp/links"], ["POST", path], ["GET", url], ["PATCH", url],
    ["DELETE", url], ["POST", url + "/speech"]] as const) {
    expect((await app.request(route, { method }, env)).status).toBe(401);
  }
  expect(db).not.toHaveBeenCalled();
});

it("開始と追加の受付は同じ経路で区別し、端末には既に聞いた問いと必要な欄だけを返す", async () => {
  const done = { ...waiting, phase: "done", turns: [{ ...turn, items: [{ ...pending, answer: "declined" }] }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_begin_introduction", waiting],
    ["rpc/fm_read_introduction", { ...talking, last_receipt: {}, questions: ["tasks", "rhythm", "tools"] }],
    ["rpc/fm_decide_introduction", done], ["rpc/fm_close_introduction", { closed: true }],
  ]));
  const questions = ["role", "projects", "tasks", "routine", "rhythm"];
  for (const input of [{ connectionId, questions }, { connectionId, questions: ["blockers", "tools"], followUp: true }]) {
    const begin = await request("POST", path, input);
    expect(await begin.json()).toEqual({ ...waiting, speech_enabled: false });
    expect(begin.headers.get("Cache-Control")).toBe("no-store");
  }
  expect(sent(db, "fm_begin_introduction")).toEqual([
    { p_grant: connectionId, p_questions: questions, p_follow_up: false },
    { p_grant: connectionId, p_questions: ["blockers", "tools"], p_follow_up: true },
  ]);
  expect(await (await request("GET", url)).json()).toEqual({ ...talking, speech_enabled: false });
  expect(await (await request("PATCH", url, { item, accept: false })).json()).toEqual({ ...done, speech_enabled: false });
  expect(sent(db, "fm_decide_introduction")).toEqual([{ p_id: id, p_item: item, p_accept: false, p_text: pending.text, p_condition: null }]);
  expect((await request("DELETE", url)).status).toBe(204);
  expect(sent(db, "fm_close_introduction")).toEqual([{ p_id: id }]);
});

it.each([
  ["claude", "Claude"], ["dot", "Dot"], ["grok_bot", "Grok Bot"], ["claude_code", "Claude Code"],
])("対話の相手の種類と表示名を区別して返す %s", async (client, label) => {
  const session = { ...waiting, client, source_label: label };
  fakeDb(session);
  expect(await (await request("GET", url)).json()).toEqual({ ...session, speech_enabled: false });
});

it("旧形式の開始、判断、読み上げはデータベースを呼ぶ前に断る", async () => {
  const db = fakeDb();
  for (const version of ["", "?v=2"]) {
    expect((await request("POST", path + version, { connectionId })).status).toBe(400);
    for (const input of [{ topic: "report" }, { key: item }]) {
      expect((await request("PATCH", url + version, { ...input, accept: true })).status).toBe(400);
    }
    for (const input of [{}, { topic: "report" }]) {
      expect((await request("POST", url + "/speech" + version, input)).status).toBe(400);
    }
  }
  expect(db).not.toHaveBeenCalled();
});

it("質問の重複、件数、未知のキー、端末から足した文や時刻は保存しない", async () => {
  const db = fakeDb();
  for (const questions of [[], ["unknown"], ["role", "role"], ["role", "projects", "people", "tasks", "routine", "rhythm", "blockers", "tools", "extra"]]) {
    expect((await request("POST", path, { connectionId, questions })).status).toBe(400);
  }
  for (const extra of [{ due_on: "2027-01-01" }, { text: "" }, { text: "あ".repeat(121) }, { question: "tasks" },
    { condition: { startMinute: 720 } }]) {
    expect((await request("PATCH", url, { item, accept: true, ...extra })).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
});

it("端末で伏せる以外の編集、別の項目、本文を足した拒否は保存しない", async () => {
  const db = fakeDb(talking);
  for (const input of [{ item: crypto.randomUUID() }, { item, text: "別の文" }, { item, text: "＊＊＊図を変更する" },
    { item, text: pending.text + "＊＊＊" }, { item, text: "他の文", accept: false }]) {
    const response = await request("PATCH", url, { accept: true, ...input });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("図");
  }
  expect(sent(db, "fm_decide_introduction")).toHaveLength(0);
});

it("別人や失効、競合、許可の不足、内容の誤りを区別する", async () => {
  for (const [body, code] of [[null, 404], [{ error: "inactive" }, 404], [{ error: "conflict" }, 409],
    [{ error: "insufficient_scope" }, 403], [{ error: "invalid" }, 400], [{ ...talking, id: crypto.randomUUID() }, 409]] as const) {
    fakeDb(body);
    const response = await request("PATCH", url, { item, accept: true });
    expect(response.status).toBe(code);
    expect(await response.text()).not.toContain(pending.text);
  }
});

it.each([
  ["routine", "毎週月曜日の9時から10時に授業", { weekdays: [2], startMinute: 540, endMinute: 600 }],
  ["routine", "毎週水曜の１４：００〜１５：３０に講義", { weekdays: [4], startMinute: 840, endMinute: 930 }],
  ["routine", "平日9時半から10時", { weekdays: [2, 3, 4, 5, 6], startMinute: 570, endMinute: 600 }],
  ["routine", "毎週土曜日の9時に授業", null],
  ["routine", "隔週月曜の9時から10時まで会議", null],
  ["routine", "今週だけ金曜の9時から10時に会議", null],
  ["routine", "月曜の9時から10時は予定がない", null],
  ["routine", "毎週金曜の9時と11時に会議", null],
  ["routine", "毎週火曜の9時から10時かもしれない", null],
  ["rhythm", "午前は集中しやすい。", {
    contextKind: "time", context: { startMinute: 0, endMinute: 720, weekdays: null, load: "any", stance: "suits" },
  }],
  ["rhythm", "自宅では重い作業が進む", { contextKind: "place", context: { place: "home", load: "heavy", stance: "suits" } }],
  ["rhythm", "図書館で集中しやすい", { contextKind: "place", context: { place: "other", load: "any", stance: "suits" } }],
  ["rhythm", "細かく区切って進める", null],
  ["role", "午前は集中しやすい", null],
  ["projects", "午前は集中しやすい", null],
  ["blockers", "午後は集中しにくい", null],
  ["tools", "図を書く道具を使う", null],
] as const)("計画には規則で読めた条件だけを渡し、LLM を呼ばない %#", async (question, text, expected) => {
  const before = { ...turn, question, items: [{ ...pending, text }] };
  const after = { ...before, items: [{ ...pending, text, answer: "accepted" }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", { ...talking, turns: [before] }],
    ["rpc/fm_decide_introduction", { ...talking, phase: "done", turns: [after] }],
  ]));
  const response = await request("PATCH", url, { item, accept: true, text });
  expect(response.status).toBe(200);
  expect(sent(db, "fm_decide_introduction")).toEqual([{ p_id: id, p_accept: true, p_item: item, p_text: text, p_condition: expected }]);
  expect(db).toHaveBeenCalledTimes(2);
});

it("どの接続でも同じ8問を開始し、プロジェクトと深掘りを含む12項目を返す", async () => {
  const questions = ["role", "projects", "people", "tasks", "routine", "rhythm", "blockers", "tools"];
  const items = Array.from({ length: 12 }, (_, index) => ({
    ...pending, id: crypto.randomUUID(), created_task: crypto.randomUUID(), text: "図版" + String(index),
    project: index === 0 ? null : "星図",
  }));
  const follow_ups = [
    { ask: "図版の締切は分かる？", state: "answered" }, { ask: "ほかに用件は？", state: "asked" },
  ];
  const turns = questions.map(question => ({
    question, ask: "分かることは？", state: "answered",
    items: question === "tasks" ? items : [], follow_ups: question === "tasks" ? follow_ups : [],
  }));
  const session = { ...talking, turns };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_begin_introduction", waiting], ["rpc/fm_read_introduction", session],
  ]));
  const grants = [connectionId, crypto.randomUUID()];
  for (const grant of grants) {
    expect((await request("POST", path, { connectionId: grant, questions })).status).toBe(200);
  }
  expect(sent(db, "fm_begin_introduction")).toEqual(grants.map(p_grant => ({ p_grant, p_questions: questions, p_follow_up: false })));
  expect(await (await request("GET", url)).json()).toEqual({ ...session, speech_enabled: false });
});

it.each([true, false])("用件の判断でタスクを作成・分解せず、候補の状態を返す accept=%s", async accept => {
  const candidate = { ...pending, created_task: crypto.randomUUID() };
  const before = { ...talking, turns: [{ ...turn, items: [candidate] }] };
  const saved = { ...candidate, text: masked, masked: true, answer: accept ? "accepted" : "declined",
    created_task: accept ? candidate.created_task : null };
  const after = { ...before, phase: "done", turns: [{ ...turn, items: [saved] }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", before], ["rpc/fm_decide_introduction", after], ["fm_profiles", consent],
  ]));
  const generation = vi.spyOn(ai, "askStructured").mockRejectedValue(new Error("fixture"));
  const response = await request("PATCH", url, { item, accept, text: masked });
  expect(await response.json()).toEqual({ ...after, speech_enabled: false });
  expect(sent(db, "fm_decide_introduction")).toEqual([{ p_id: id, p_accept: accept, p_item: item, p_text: masked, p_condition: null }]);
  expect(db.mock.calls.map(([address]) => address.pathname)).toEqual([
    "/rest/v1/rpc/fm_read_introduction", "/rest/v1/rpc/fm_decide_introduction",
  ]);
  expect(generation).not.toHaveBeenCalled();
});

it.each([null, "open", "inbox"] as const)("見送り後の残件に朝夜の予約を合わせる %s", async remaining => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object } = scheduler({ ...await ringEnv("INTRODUCTION"), TIME_ZONE: env.TIME_ZONE });
  const bindings = { CALL_SCHEDULER: { idFromName: (name: string) => name, get: (name: string) => {
    expect(name).toBe(userId);
    return object;
  } } };
  const scheduled = async () => (await object.scheduled()).map(call => call.kind);
  await object.setRules(rules({ morningMinutes: 481, eveningMinutes: 1320 }));
  await object.setTaskContact(true, start);
  expect(await scheduled()).toEqual(["morning", "evening"]);
  const candidate = { ...pending, created_task: crypto.randomUUID() };
  const before = { ...waiting, phase: "review", turns: [{ ...turn, items: [candidate] }] };
  const after = { ...waiting, phase: "done", turns: [{ ...turn, items: [{ ...pending, answer: "declined" }] }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", before], ["rpc/fm_decide_introduction", after],
    ["fm_tasks", remaining ? [{ status: remaining }] : []],
  ]));
  vi.setSystemTime(start + 1);
  expect((await request("PATCH", url, { item, accept: false }, { bindings })).status).toBe(200);
  expect(await scheduled()).toEqual(remaining ? ["morning", "evening"] : []);
  expect(db.mock.calls.map(([address]) => address.pathname)).toEqual([
    "/rest/v1/rpc/fm_read_introduction", "/rest/v1/rpc/fm_decide_introduction", "/rest/v1/fm_tasks",
  ]);
  expect(db.mock.calls.at(-1)?.[0].searchParams.get("status")).toBe("in.(open,inbox)");
});

it.each(["people", "accepted", "open", "limit", "conflict"])("候補が消えなかった判断で朝夜の予約を動かさない %s", async state => {
  const question = state === "people" ? "people" : "tasks";
  const accept = state === "accepted";
  const candidate = { ...pending, created_task: state === "limit" || question === "people" ? null : crypto.randomUUID() };
  const before = { ...waiting, phase: "review", turns: [{ ...turn, question, items: [candidate] }] };
  const saved = { ...candidate, answer: accept ? "accepted" : "declined" };
  const after = { ...waiting, phase: "done", turns: [{ ...turn, question, items: [saved] }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", before], ["rpc/fm_decide_introduction", state === "conflict" ? { error: "conflict" } : after],
  ]));
  const { bindings } = fakeScheduler();
  const response = await request("PATCH", url, { item, accept }, { bindings });
  expect(response.status).toBe(state === "conflict" ? 409 : 200);
  expect(sent(db, "fm_tasks")).toHaveLength(0);
});

it("見送り済みの用件の再送時は、削除済みIDを必要とせずに残件を読み直す", async () => {
  const done = { ...waiting, phase: "done", turns: [{ ...turn, items: [{ ...pending, answer: "declined" }] }] };
  fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", done], ["rpc/fm_decide_introduction", done], ["fm_tasks", []],
  ]));
  const { CALL_SCHEDULER, bindings } = fakeScheduler();
  const sync = vi.spyOn(CALL_SCHEDULER.get(), "setTaskContact");
  expect((await request("PATCH", url, { item, accept: false }, { bindings })).status).toBe(200);
  expect(sync).toHaveBeenCalledWith(false, expect.any(Number), undefined);
});

const speechPath = url + "/speech";

function audioFixture() {
  const rows = new Map<string, unknown>([["rpc/fm_read_introduction", talking], ["fm_profiles", consent]]);
  fakeDb(rows);
  const underlying = globalThis.fetch;
  const limit = vi.fn(() => Promise.resolve({ success: true }));
  const groupLimit = vi.fn(() => Promise.resolve({ success: false }));
  const bindings = {
    ELEVENLABS_API_KEY: crypto.randomUUID(), INTRODUCTION_SPEECH_LIMITER: { limit }, GROUP_LIMITER: { limit: groupLimit },
  };
  const speech = vi.fn((address: string, init: RequestInit) => {
    expect(new URL(address).origin).toBe("https://api.elevenlabs.io");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } }));
  });
  vi.stubGlobal("fetch", (address: string, init: RequestInit) =>
    new URL(address).origin === env.SUPABASE_URL ? underlying(address, init) : speech(address, init));
  const play = (body: object, config: object = bindings) => request("POST", speechPath, body, { bindings: config });
  return { rows, speech, bindings, play, groupLimit, limit };
}

it("質問のせりふと伏せ字後の答えを別々の声で読み、根拠・日付・識別子は渡さない", async () => {
  const { bindings, speech, play, groupLimit, limit } = audioFixture();
  expect(await (await request("GET", url, undefined, { bindings })).json()).toMatchObject({ speech_enabled: true });
  for (const input of [{ question: "tasks" }, { item, text: masked }, { question: "rhythm" }, { item }]) {
    const response = await play(input);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  }
  const bodies = speech.mock.calls.map(([, init]) => typeof init.body === "string" ? init.body : "");
  expect(bodies.map(body => (JSON.parse(body) as { text: string }).text)).toEqual([turn.ask, masked, asked.ask, pending.text]);
  expect(bodies[1]).not.toContain("架空氏");
  for (const body of bodies) {
    for (const privateField of [pending.evidence, id, item, waiting.expires_at, waiting.source_label]) expect(body).not.toContain(privateField);
  }
  const voices = speech.mock.calls.map(([address]) => new URL(address).pathname);
  expect(voices[0]).not.toBe(voices[1]);
  expect(voices[2]).toBe(voices[0]);
  expect(voices[3]).toBe(voices[1]);
  expect(limit).toHaveBeenCalledTimes(4);
  expect(limit).toHaveBeenCalledWith({ key: userId });
  expect(groupLimit).not.toHaveBeenCalled();
});

it("まだ聞いていない問い、他の項目、任意の本文を読まず、期限切れの本文を返さない", async () => {
  const { rows, speech, play, limit } = audioFixture();
  expect((await play({ question: "role" })).status).toBe(409);
  for (const input of [{ item: crypto.randomUUID() }, { item, text: "別の答え" }, { item, text: "＊＊＊を作り直す" },
    { item, question: "tasks" }, { question: "tasks", text: turn.ask }, { question: "other" }]) {
    expect((await play(input)).status).toBe(400);
  }
  rows.set("rpc/fm_read_introduction", { error: "inactive" });
  expect((await play({ item, text: masked })).status).toBe(404);
  expect(speech).not.toHaveBeenCalled();
  expect(limit).not.toHaveBeenCalled();
});

it("読み上げには本人の有効な同意、鍵、専用の回数制限のすべてが必要", async () => {
  const { bindings, rows, speech, play, limit } = audioFixture();
  async function disabled(config: object) {
    expect(await (await request("GET", url, undefined, { bindings: config })).json()).toMatchObject({ speech_enabled: false });
    expect((await play({ item, text: masked }, config)).status).toBe(403);
  }
  await disabled({ ...bindings, ELEVENLABS_API_KEY: " " });
  await disabled({ ...bindings, INTRODUCTION_SPEECH_LIMITER: undefined });
  for (const profile of [[], [{ ai_consent_version: "ai-v1", ai_consent_at: waiting.expires_at }], { malformed: true }]) {
    rows.set("fm_profiles", profile);
    await disabled(bindings);
  }
  expect(speech).not.toHaveBeenCalled();
  expect(limit).not.toHaveBeenCalled();
});

it("利用者ごとに専用の制限で連続再生を許可し、超過したら音声合成の前に止める", async () => {
  const { play, limit, speech, groupLimit } = audioFixture();
  for (let i = 0; i < 30; i++) expect((await play({ question: "tasks" })).status).toBe(200);
  limit.mockResolvedValueOnce({ success: false });
  const limited = await play({ item, text: masked });
  expect(limited.status).toBe(429);
  expect(await limited.json()).toEqual({ error: "rate_limited" });
  expect(speech).toHaveBeenCalledTimes(30);
  expect(groupLimit).not.toHaveBeenCalled();
});

it("音声合成の失敗、形式違い、通信断では本文を含まないエラーを返す", async () => {
  const { speech, play } = audioFixture();
  speech.mockResolvedValueOnce(new Response("出力できない文", { status: 403 }))
    .mockResolvedValueOnce(Response.json({ error: "出力できない文" })).mockRejectedValueOnce(new Error("通信失敗"));
  for (let i = 0; i < 3; i++) {
    const response = await play({ item, text: masked });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "speech_unavailable" });
  }
});
