import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import worker, { app } from "../../src/index";
import { indexTaskForDecomposition } from "../../src/memory/memory-background";
import { env as workerEnv } from "../calls/scheduling/ring-support";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { background, fakeDb, request, userId } from "../groups/group-request";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const callId = crypto.randomUUID();
const now = "2026-12-16T09:00:00+09:00";
const model = "sarashina3-embedding";
const fact = (body: string) => ({ id: crypto.randomUUID(), body });
const updated = fact("変更後の教材");
const approved = [fact("追加した授業"), updated, fact("従来の形式の事実")];
const item = (title: string, detail: object) => ({
  id: crypto.randomUUID(), call_id: callId, accepted: null, item_group: "memory", title, detail,
});
const context = { contextKind: "fact", context: null };
const items = [
  item("追加した授業", { memoryChange: { action: "add", ...context } }),
  item("変更後の教材", { memoryChange: { action: "update", ...context, id: updated.id, before: "変更前の教材" } }),
  item("従来の形式の事実", { lasting: true }),
  item("却下した項目", { lasting: true }),
];
const acceptedIds = items.slice(0, 3).map(row => row.id);
const consent = { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: now };
const job = (body: string) => ({ kind: "memory", display_name: "空想", ticket: crypto.randomUUID(), body, context_kind: "fact",
  confirmed_at: now, superseded_by: null, superseded_at: null, ...consent });
const task = (title: string, goal: string) => ({
  kind: "task", task_status: "open", display_name: "空想", ticket: crypto.randomUUID(), title, goal, ...consent,
});
const embedding = { data: [{ embedding: [3, 4, ...Array<number>(1534).fill(0)] }] };
const sentText = z.strictObject({ task_type: z.string(), model: z.literal(model), input: z.string() });
const saved = z.strictObject({ p_ticket: z.uuid(), p_model: z.literal(model), p_embedding: z.string().nullable() });
const service = "service-fixture";

function fixture(options: {
  jobs?: object[]; ranks?: object[]; conflict?: boolean; key?: string; role?: string; reply?: () => Response;
  scores?: number[]; failure?: string; status?: number;
} = {}) {
  const jobs = options.jobs ?? approved.map(item => job(item.body));
  const ranks = options.ranks ?? [];
  const calls: { name: string; body: unknown; signal?: AbortSignal | null; role: boolean }[] = [];
  const work = background();
  fakeDb().mockImplementation((url, init) => {
    const name = url.pathname.split("/").at(-1) ?? "";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ name, body, signal: init.signal, role: new Headers(init.headers).get("apikey") === service });
    if (options.failure === name) return new Response(null, { status: options.status ?? 503 });
    switch (name) {
      case "fm_calls":
        return Response.json([{ id: callId, kind: "manual", conversation_id: null, started_at: now, ended_at: null, summary: "" }]);
      case "fm_call_items": return Response.json(url.searchParams.has("accepted") ? [] : items);
      case "fm_apply_call_review": return Response.json(options.conflict ? null : acceptedIds.length);
      case "fm_claim_embedding": return Response.json(jobs.shift() ?? null);
      case "fm_claim_memory_rank": return Response.json(ranks.shift() ?? null);
      case "fm_finish_memory_rank":
      case "fm_finish_embedding": return Response.json(true);
      case "embeddings": return options.reply?.() ?? Response.json(embedding);
      case "completions": return Response.json({
        choices: [{
          message: {
            content: JSON.stringify(options.scores ? { scores: options.scores } : { summary: "", items: [] }),
          }
        }]
      });
      case "fm_tasks": return Response.json(init.method === "POST" ? [{
        id: crypto.randomUUID(), title: "候補", goal: "提出", status: "inbox", source: "manual", category_id: null,
        created_at: now, updated_at: now, due_at: null, completed_at: null, load: "normal", decompose_failed: false,
      }] : []);
      default: return Response.json([]);
    }
  });
  const bindings = {
    ...fakeScheduler().bindings, SARASHINA_API_KEY: options.key ?? "fixture", SUPABASE_SERVICE_ROLE_KEY: options.role ?? service,
    OPENAI_API_KEY: "fixture", OPENAI_MODEL: "test",
  };
  const sent = (name: string) => calls.filter(call => call.name === name);
  const post = (path: string, body: object) => request("POST", `/v1/calls/${callId}/${path}?supportsMemoryChanges=true`, body,
    { bindings, ctx: work.ctx });
  return {
    calls, sent, post, work, bindings, inputs: () => sent("embeddings").map(call => sentText.parse(call.body).input),
    async apply() {
      const response = await post("apply", { acceptedIds });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ applied: 3, decomposed: 0, decomposeFailed: [] });
    },
  };
}

it("通話終了の未承認の文と衝突時のデータを送らない", async () => {
  const state = fixture({ conflict: true });
  expect((await state.post("finish", { noted: [{ group: "memory", title: "未承認の候補" }] })).status).toBe(200);
  expect(state.sent("completions")).toHaveLength(1);
  expect((await state.post("apply", { acceptedIds })).status).toBe(409);
  expect(state.inputs()).toEqual([]);
  expect(state.work.waits).toHaveLength(0);
});

it("反映の応答は埋め込みを待たず、追加・変更・従来形式の文を個別に正規化して保存する", async () => {
  let release: (() => void) | undefined;
  const state = fixture({
    reply: () => {
      if (release) return Response.json(embedding);
      return new Response(new ReadableStream({
        start(controller) {
          release = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(embedding)));
            controller.close();
          };
        },
      }));
    }
  });
  await state.apply();
  expect(state.work.waits).toHaveLength(1);
  expect(state.sent("fm_apply_call_review")[0]?.body).toMatchObject({
    p_item_ids: acceptedIds, p_memories: [{ item_id: acceptedIds[2], kind: "long", body: "従来の形式の事実" }],
  });
  expect(state.sent("fm_finish_embedding")).toHaveLength(0);
  expect(state.inputs()).toHaveLength(1);
  release?.();
  await state.work.finish();
  expect(state.inputs()).toEqual(approved.map(row => row.body));
  expect(state.sent("embeddings").map(call => sentText.parse(call.body).task_type)).toEqual(Array<string>(3).fill("RETRIEVAL_DOCUMENT"));
  expect(state.calls.filter(call => call.role).map(call => call.name)).toEqual([
    ...approved.flatMap(() => ["fm_claim_embedding", "fm_finish_embedding"]), "fm_claim_embedding", "fm_claim_memory_rank",
  ]);
  for (const call of state.sent("fm_claim_embedding")) expect(call.body).toEqual({ p_user_id: userId, p_task_id: null });
  for (const call of state.sent("fm_finish_embedding")) {
    const vector = z.number().array().length(1536).parse(JSON.parse(saved.parse(call.body).p_embedding ?? "null"));
    expect(vector.slice(0, 2)).toEqual([0.6, 0.8]);
  }
});

it("Inbox 保存からも別々のタスクを題名とゴールで引き、送信対象外も再取得し続けない", async () => {
  const state = fixture({
    jobs: [
      task("ゼミの図案", "資料を提出する"), task("貸出本の返却", ""), task("教材の確認", "睡眠時間"),
      task("電話 03 0000 0000", "確認"), job("服薬"), job("架空町1-2-3"), job("場所は図書館"),
      { ...job("自宅で進む"), context_kind: "place" }, { ...job("夕方に進む"), context_kind: "time" },
      { ...job("空想は図を先に描く"), context_kind: "way" },
    ]
  });
  const response = await request("POST", "/v1/tasks", { status: "inbox", title: "候補", goal: "提出" },
    { bindings: state.bindings, ctx: state.work.ctx });
  expect(response.status).toBe(201);
  await state.work.finish();
  expect(state.inputs()).toEqual(["ゼミの図案\n資料を提出する", "貸出本の返却", "場所は図書館", "[伏字]は図を先に描く"]);
  expect(state.sent("embeddings").map(call => sentText.parse(call.body).task_type))
    .toEqual(["RETRIEVAL_QUERY", "RETRIEVAL_QUERY", "RETRIEVAL_DOCUMENT", "RETRIEVAL_DOCUMENT"]);
  expect(state.sent("fm_finish_embedding").filter(call => saved.parse(call.body).p_embedding === null)).toHaveLength(6);
});

it("確認前と置き換え済みの記憶はジョブを受け取っても送らない", async () => {
  const state = fixture({ jobs: [
    task("空想の発表", "空想が発表する"),
    task("空想さんの発表", "空想さんが発表する"),
    task("空想さんの発表", "連絡先は a@example.invalid"),
    { ...job("案のまま"), confirmed_at: null },
    { ...job("別の記憶に変更"), superseded_by: crypto.randomUUID(), superseded_at: now },
    { ...job("変更先を削除済み"), superseded_at: now },
    job("本人が確認したこと"),
  ] });
  await request("POST", "/v1/tasks", { status: "inbox", title: "課題を送る" }, { bindings: state.bindings, ctx: state.work.ctx });
  await state.work.finish();
  expect(state.inputs()).toEqual(["[伏字]の発表\n[伏字]が発表する", "[伏字]さんの発表\n[伏字]さんが発表する", "本人が確認したこと"]);
});

it.each([{ key: "" }, { role: "" }, { jobs: [{ ...job("未同意"), ai_consent_version: "ai-v1" }] },
{ jobs: [{ ...job("未同意"), ai_consent_at: null }] }])("鍵か有効な同意が無い場合は送らない %#", async options => {
  const state = fixture(options);
  await state.apply();
  await state.work.finish();
  expect(state.inputs()).toEqual([]);
  if ("key" in options || "role" in options) expect(state.sent("fm_claim_embedding")).toHaveLength(0);
});

it.each([{ failure: "fm_claim_embedding" }, { failure: "fm_finish_embedding" },
{ failure: "embeddings", status: 429 }, { failure: "embeddings", status: 403 }])(
  "DB・上流障害時も保存の結果は変えず、次の文を送らない %#", async options => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fixture(options);
    await state.apply();
    await state.work.finish();
    expect(state.inputs()).toHaveLength(options.failure === "fm_claim_embedding" ? 0 : 1);
    if (options.failure === "embeddings") expect(state.sent("fm_finish_embedding")).toHaveLength(0);
  },
);

it("中断した応答を保存しない", async () => {
  const abort = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ reply: () => { abort.abort(); return Response.json(embedding); } });
  await state.apply();
  await state.work.finish();
  expect(state.inputs()).toHaveLength(1);
  expect(state.sent("fm_finish_embedding")).toHaveLength(0);
});

it("MCP からの追加は作成した候補だけを処理し、本人の記憶を MCP 応答に含めない", async () => {
  const id = crypto.randomUUID();
  const db = fakeDb().mockImplementation(url => {
    if (url.pathname.endsWith("/fm_mcp_auth")) return Response.json(true);
    if (url.pathname.endsWith("/fm_mcp_add_task")) return Response.json(id);
    return Response.json(null);
  });
  const work = background();
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("/", "_").replaceAll("+", "-").replaceAll("=", "");
  const response = await app.request("/mcp", {
    method: "POST", headers: { Authorization: "Bearer fma_" + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_task", arguments: { title: "発表" } } }),
  }, {
    SUPABASE_URL: "https://db.example.invalid", SUPABASE_PUBLISHABLE_KEY: "publishable",
    SUPABASE_SERVICE_ROLE_KEY: service, SARASHINA_API_KEY: "fixture", OPENAI_API_KEY: "fixture", OPENAI_MODEL: "test",
  }, work.ctx);
  await work.finish();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { structuredContent: { id, status: "inbox" } } });
  expect(work.waits).toHaveLength(1);
  const claims = db.mock.calls.filter(([url]) => url.pathname.includes("/fm_claim_"));
  expect(claims.every(([, init]) => new Headers(init.headers).get("apikey") === service)).toBe(true);
  expect(claims.map(([, init]) => JSON.parse(z.string().parse(init.body)) as unknown))
    .toEqual([{ p_task_id: id, p_user_id: null }, { p_task_id: id, p_user_id: null }]);
});

it("分解前は MCP の受信箱を送らず、承認後に指定した1件だけを埋め込む", async () => {
  const id = crypto.randomUUID();
  const approved = task("展示の準備", "模型を並べる");
  const state = fixture({ jobs: [{ ...approved, task_status: "inbox" }, approved, task("別の用事", "")] });
  const env = { ...await workerEnv("INDEX"), ...state.bindings, SUPABASE_URL: "https://db.example.invalid" };
  const index = () => indexTaskForDecomposition(env, id, new AbortController().signal);
  await index();
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_finish_embedding")).toHaveLength(0);
  await index();
  expect(state.inputs()).toEqual(["展示の準備\n模型を並べる"]);
  expect(state.sent("fm_claim_embedding").map(row => row.body)).toEqual(
    Array<unknown>(2).fill({ p_user_id: null, p_task_id: id }));
  expect(state.sent("fm_finish_embedding")).toHaveLength(1);
  expect(state.sent("fm_claim_memory_rank")).toHaveLength(0);
});

it("分解前も鍵なし・中断時は取得せず、同意が旧版なら外に送らない", async () => {
  const state = fixture({ jobs: [{ ...task("断片", ""), ai_consent_version: "ai-v1" }] });
  const env = { ...await workerEnv("INDEX"), ...state.bindings, SUPABASE_URL: "https://db.example.invalid" };
  const id = crypto.randomUUID();
  const signal = new AbortController().signal;
  await indexTaskForDecomposition({ ...env, SARASHINA_API_KEY: "" }, id, signal);
  await indexTaskForDecomposition({ ...env, SUPABASE_SERVICE_ROLE_KEY: "" }, id, signal);
  await indexTaskForDecomposition(env, id, AbortSignal.abort());
  expect(state.calls).toHaveLength(0);
  await indexTaskForDecomposition(env, id, signal);
  expect(state.calls.map(call => call.name)).toEqual(["fm_claim_embedding"]);
});

const rank = {
  ...task("模型の発表", "教室で実演する"),
  candidates: [
    { id: crypto.randomUUID(), context_kind: "fact", body: "実演には模型が必要" },
    { context_kind: "fact", body: "架空町1-2-3" }, { context_kind: "way", body: "最初に模型を組む" },
    { context_kind: "fact", body: "架空の連絡先 a@example.invalid" },
  ],
};

it("15分 cron は本人を指定せず取りこぼしを埋め、同じ候補を飛ばし、許可した文だけを1回で採点する", async () => {
  const state = fixture({
    jobs: Array.from({ length: 11 }, (_, i) => job("記録" + String(i))),
    ranks: [{ unchanged: true }, rank], scores: [60, 90]
  });
  const runtime = { ...await workerEnv("INDEX"), ...state.bindings, ELEVENLABS_AGENT_ID: "", SUPABASE_URL: "https://db.example.invalid" };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => { waits.push(promise); } } as ExecutionContext;
  worker.scheduled({ cron: "*/15 * * * *", scheduledTime: 0, noRetry: () => undefined }, runtime, ctx);
  await Promise.all(waits);
  expect(state.inputs()).toHaveLength(11);
  expect(state.sent("fm_claim_embedding")[0]?.body).toEqual({ p_user_id: null, p_task_id: null });
  expect(state.sent("completions")).toHaveLength(1);
  const { messages } = z.object({ messages: z.array(z.object({ content: z.string() })) }).parse(state.sent("completions")[0]?.body);
  expect(JSON.parse(messages[1]?.content ?? "null")).toEqual({
    task: { title: rank.title, goal: rank.goal },
    memories: [{ body: "実演には模型が必要", context_kind: "fact" }, { body: "最初に模型を組む", context_kind: "way" }],
  });
  expect(state.sent("fm_finish_memory_rank")[0]?.body).toEqual({ p_ticket: rank.ticket, p_scores: [60, 0, 90, 0] });
});

it.each([[101, 1], [1], [0.5, 6]])("不完全または不正な採点を保存しない %#", async (...scores) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ jobs: [], ranks: [rank], scores });
  await state.apply();
  await state.work.finish();
  expect(state.sent("completions")).toHaveLength(1);
  expect(state.sent("fm_finish_memory_rank")).toHaveLength(0);
});
