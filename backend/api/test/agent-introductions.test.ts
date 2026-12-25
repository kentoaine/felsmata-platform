import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import * as context from "../src/decomposition-context";
import * as ai from "../src/openai";
import { taskRow } from "./task-tree-api";
import { env, fakeDb, request } from "./group-request";

const id = crypto.randomUUID();
const connectionId = crypto.randomUUID();
const path = "/v1/mcp/introductions";
const date = "2026-12-25T03:30:00Z";
const item = {
  topic: "seminar", text: "ゼミの発表資料を作る", basis: "user_said", kind: "task", due_on: "2027-01-07", answer: "pending",
};
const waiting = { id, phase: "waiting", expires_at: date, items: [] };
const ready = { ...waiting, phase: "ready", items: [item] };
const bindings = { ELEVENLABS_API_KEY: "fixture" };
const consent = [{ ai_consent_version: "ai-v2", ai_consent_at: "2026-12-20T06:00:00Z" }];
const url = path + "/" + id;
const say = url + "/speech";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("認証前は接続・候補・読み上げを利用できない", async () => {
  const db = fakeDb();
  for (const [method, route] of [["POST", path], ["GET", url], ["PATCH", url], ["DELETE", url], ["POST", say]] as const) {
    expect((await app.request(route, { method }, env)).status).toBe(401);
  }
  expect(db).not.toHaveBeenCalled();
});

it("同じ会話で許可済みの接続を指定し、受信と個別の返事を確認する", async () => {
  const done = { ...ready, phase: "done", items: [{ ...item, answer: "declined" }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_begin_introduction", waiting], ["rpc/fm_read_introduction", { ...ready, private_field: "秘密" }],
    ["rpc/fm_decide_introduction", done], ["rpc/fm_close_introduction", { closed: true }],
  ]));
  const begin = await request("POST", path, { connectionId });
  expect(await begin.json()).toEqual({ ...waiting, speech_enabled: false });
  expect(begin.headers.get("Cache-Control")).toContain("no-store");
  expect(await (await request("GET", url)).json()).toEqual({ ...ready, speech_enabled: false });
  expect(await (await request("PATCH", url, { topic: "seminar", accept: false })).json()).toEqual({ ...done, speech_enabled: false });
  expect((await request("DELETE", url)).status).toBe(204);
  expect(db.mock.calls.map(([, init]) => JSON.parse(typeof init.body === "string" ? init.body : "null") as unknown)).toEqual([
    { p_grant: connectionId }, { p_id: id }, { p_id: id, p_topic: "seminar", p_accept: false }, { p_id: id },
  ]);
});

it("別人や失効した会話、二重に異なる判断をした場合は成功と表示しない", async () => {
  for (const [body, status] of [[null, 404], [{ error: "conflict" }, 409], [{ error: "inactive" }, 404],
    [{ error: "insufficient_scope" }, 403]] as const) {
    fakeDb(body);
    const result = await request("PATCH", url, { topic: "seminar", accept: true });
    expect(result.status).toBe(status);
    expect(await result.text()).not.toContain("ゼミ");
  }
});

it("候補の内容・接続名・提出先・本文を端末から勝手に追加できない", async () => {
  const db = fakeDb();
  for (const [method, route, input] of [
    ["POST", path, { connectionId, text: "自由入力" }],
    ["PATCH", url, { topic: "seminar", accept: true, due_on: "2026-12-30" }],
    ["PATCH", url, { topic: "自由入力", accept: true }],
    ["POST", say, { topic: "seminar", text: "自由入力" }],
  ] as const) {
    const response = await request(method, route, input);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("自由入力");
  }
  expect(db).not.toHaveBeenCalled();
});

it("クラウドAIへの同意がないときは承認したタスクだけ残し、分解や音声合成は送信しない", async () => {
  const done = { ...ready, phase: "done", items: [{ ...item, answer: "accepted" }] };
  const rows = new Map<string, unknown>([
    ["rpc/fm_decide_introduction", { ...done, created_task: crypto.randomUUID() }],
    ["rpc/fm_read_introduction", done],
    ["fm_profiles", [{ ai_consent_version: null, ai_consent_at: null }]],
  ]);
  const db = fakeDb(rows);
  const saved = await request("PATCH", url, { topic: "seminar", accept: true }, { bindings });
  expect(await saved.json()).toEqual({ ...done, speech_enabled: false });
  rows.set("rpc/fm_read_introduction", ready);
  expect((await request("POST", say, { topic: "seminar" }, { bindings })).status).toBe(403);
  expect(db.mock.calls.every(([u]) => !u.pathname.includes("fm_tasks"))).toBe(true);
});

it("承認直後の最初の同意確認で失効した場合も、古い候補を返さない", async () => {
  const done = { ...ready, phase: "done", items: [{ ...item, answer: "accepted" }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_decide_introduction", { ...done, created_task: crypto.randomUUID() }],
    ["rpc/fm_read_introduction", { error: "inactive" }], ["fm_profiles", []],
  ]));
  const result = await request("PATCH", url, { topic: "seminar", accept: true }, { bindings });
  expect(result.status).toBe(404);
  expect(await result.text()).not.toContain(item.text);
  expect(db.mock.calls.every(([u]) => !u.pathname.includes("fm_tasks"))).toBe(true);
});

it("保存済みのタスクの読み直しに失敗しても、本人の承認は取り消されない", async () => {
  const done = { ...ready, phase: "done", items: [{ ...item, answer: "accepted" }] };
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_decide_introduction", { ...done, created_task: crypto.randomUUID() }],
    ["fm_tasks", []], ["fm_profiles", consent], ["rpc/fm_read_introduction", done],
  ]));
  const saved = await request("PATCH", url, { topic: "seminar", accept: true }, { bindings });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ ...done, speech_enabled: true });
  expect(db.mock.calls.filter(([u]) => u.pathname.endsWith("/fm_tasks"))).toHaveLength(1);
});

it.each(["withdrawn", "unreadable", "active"] as const)("自動分解の直前と返答前に確認し直す %s", async state => {
  const task = taskRow({ source: "mcp", title: "授業課題に回答する", kind: "coursework", decompose_failed: true });
  const done = { ...ready, phase: "done", items: [{ ...item, topic: "coursework", text: task.title, answer: "accepted" }] };
  const rows = new Map<string, unknown>([
    ["fm_tasks", [task]], ["fm_profiles", consent], ["fm_task_questions", []], ["fm_task_kind_weights", []],
    ["rpc/fm_read_introduction", done], ["rpc/fm_decide_introduction", { ...done, created_task: task.id }],
  ]);
  fakeDb(rows);
  const generation = vi.spyOn(ai, "askStructured").mockRejectedValue(new Error("fixture"));
  const loaded = vi.spyOn(context, "loadDecompositionContext").mockImplementation(() => {
    if (state === "withdrawn") {
      rows.set("fm_profiles", []);
      rows.set("rpc/fm_read_introduction", { error: "inactive" });
    } else if (state === "unreadable") {
      rows.set("fm_profiles", { malformed: true });
    }
    return Promise.resolve(undefined);
  });
  const response = await request("PATCH", url, { topic: "coursework", accept: true }, { bindings });
  expect(loaded).toHaveBeenCalledOnce();
  expect(generation).toHaveBeenCalledTimes(state === "active" ? 1 : 0);
  if (state === "withdrawn") {
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(task.title);
  } else {
    expect(await response.json()).toEqual({ ...done, speech_enabled: state === "active" });
  }
});

it("会話に届いた候補だけを、日付や受け取った文字列を送らずに読み上げる", async () => {
  fakeDb(new Map<string, unknown>([
    ["rpc/fm_read_introduction", { ...ready, items: [{ ...item, text: "文字列は読まない" }] }], ["fm_profiles", consent],
  ]));
  const underlying = globalThis.fetch;
  const speech = vi.fn((u: string, init: RequestInit) => {
    expect(u).toContain("/v1/text-to-speech/");
    expect(init.method).toBe("POST");
    return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } }));
  });
  vi.stubGlobal("fetch", (u: string, init: RequestInit) => u.startsWith("https://api.elevenlabs.io/") ? speech(u, init) : underlying(u, init));
  expect((await request("POST", say, { topic: "morning" }, { bindings })).status).toBe(409);
  const response = await request("POST", say, { topic: "seminar" }, { bindings });
  expect(response.headers.get("Content-Type")).toBe("audio/mpeg");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect(speech).toHaveBeenCalledTimes(1);
  const received = speech.mock.calls[0]?.[1].body;
  const body = typeof received === "string" ? received : "";
  expect(body).toContain("ゼミの発表資料");
  for (const secret of ["文字列は読まない", "2027-01-07", id, connectionId]) expect(body).not.toContain(secret);
});

it("初回の好みと確認済みの好みが食い違えば、3件以内の形を保ち、別の確認先を示す", async () => {
  const earlier = { id: crypto.randomUUID(), kind: "long", body: "午前中は重い作業を避けたい", created_at: date,
    confirmed_at: date, expires_at: null, context_kind: "time",
    context: { startMinute: 480, endMinute: 600, weekdays: null, stance: "avoid", load: "heavy" } };
  const memory = { topic: "morning", text: "朝の6時から12時に集中しやすい", basis: "user_said", kind: "memory", due_on: null };
  const active = { ...memory, answer: "pending", intake: { kind: "preference", observed_at: date,
    structured: { contextKind: "time", context: { ...earlier.context, startMinute: 360, endMinute: 720, stance: "suits" } } } };
  const replacement = { target: "memory", id: earlier.id, before: earlier.body, relation: "contradicts" };
  const approved = { ...memory, answer: "accepted", pending_context_id: crypto.randomUUID(), replacement };
  const done = { ...ready, phase: "done", items: [approved] };
  const db = fakeDb();
  let decided = false;
  let review: unknown;
  db.mockImplementation((target, init) => {
    if (target.pathname.endsWith("/fm_read_introduction")) return Response.json(decided ? done : { ...ready, items: [active] });
    if (target.pathname.endsWith("/fm_profiles")) return Response.json(consent);
    if (target.pathname.endsWith("/fm_memories")) return Response.json([earlier]);
    if (target.pathname.endsWith("/fm_decide_introduction")) {
      review = JSON.parse(typeof init.body === "string" ? init.body : "{}");
      decided = true;
      return Response.json(done);
    }
    return Response.json([]);
  });
  const displayed = await request("GET", url);
  expect(await displayed.json()).toEqual({ ...ready, items: [{ ...memory, answer: "pending", observed_at: date }], speech_enabled: false });
  const saved = await request("PATCH", url, { topic: "morning", accept: true });
  expect(review).toEqual({ p_id: id, p_topic: "morning", p_accept: true, p_review: { kind: "preference", confidence: 0, replacement } });
  expect(await saved.json()).toEqual({ ...done, items: [{ ...approved,
    question: "前は「午前中は重い作業を避けたい」と聞きました。今は「朝の6時から12時に集中しやすい」ですか？" }], speech_enabled: false });
});

it("初回確認の種類を増やさず、4件目や未知の種類を含む候補を端末に返さない", async () => {
  for (const items of [[item, item, item, item], [{ ...item, kind: "preference" }]]) {
    fakeDb({ ...ready, items });
    const result = await request("GET", url);
    expect(result.status).toBe(502);
    expect(await result.text()).not.toContain(item.text);
  }
});
