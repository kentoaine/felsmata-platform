import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import * as context from "../../src/decomposition-context";
import * as ai from "../../src/openai";
import { taskRow } from "../task-tree-api";
import { env, fakeDb, request } from "../group-request";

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

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

it("質問の重複、件数、未知のキー、端末から足した文や時刻は保存しない", async () => {
  const db = fakeDb();
  for (const questions of [[], ["unknown"], ["role", "role"], ["role", "projects", "tasks", "routine", "rhythm", "tools"]]) {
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

it.each(["active", "withdrawn", "unreadable", "changed"] as const)("反映したタスクだけを端末で伏せた文で分解し、送信前と返答前に再確認する %s", async state => {
  const task = taskRow({ title: state === "changed" ? "別の題" : masked, source: "mcp", decompose_failed: true });
  const saved = { ...pending, text: masked, masked: true, answer: "accepted", created_task: task.id };
  const after = { ...talking, turns: [{ ...turn, items: [saved] }, asked] };
  const rows = new Map<string, unknown>([
    ["rpc/fm_read_introduction", talking], ["rpc/fm_decide_introduction", after],
    ["fm_tasks", [task]], ["fm_profiles", consent], ["fm_task_questions", []], ["fm_task_kind_weights", []],
  ]);
  const db = fakeDb(rows);
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (u: string, init: RequestInit) => {
    if (new URL(u).pathname.endsWith("/fm_decide_introduction")) rows.set("rpc/fm_read_introduction", after);
    return original(u, init);
  });
  const generation = vi.spyOn(ai, "askStructured").mockRejectedValue(new Error("fixture"));
  vi.spyOn(context, "loadDecompositionContext").mockImplementation(() => {
    if (state === "withdrawn") rows.set("rpc/fm_read_introduction", { error: "inactive" });
    if (state === "unreadable") rows.set("fm_profiles", { malformed: true });
    return Promise.resolve(undefined);
  });
  const response = await request("PATCH", url, { item, accept: true, text: masked });
  expect(sent(db, "fm_decide_introduction")).toEqual([{ p_id: id, p_accept: true, p_item: item, p_text: masked, p_condition: null }]);
  expect(generation).toHaveBeenCalledTimes(state === "active" ? 1 : 0);
  if (state === "active") {
    expect(JSON.stringify(generation.mock.calls)).toContain(masked);
    expect(JSON.stringify(generation.mock.calls)).not.toMatch(/架空氏|共同作業のメモ/u);
  }
  if (state === "withdrawn") {
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("図");
  } else {
    expect(await response.json()).toEqual({ ...after, speech_enabled: false });
  }
});
