import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { app } from "../../src/index";
import { reserveMcpQueries } from "../../src/memory/memory-background";
import { embedMissingQueries, hashQueries } from "../../src/memory/query-embeddings";
import { env as workerEnv } from "../calls/scheduling/ring-support";
import { toolList } from "../../src/mcp/mcp-tools";
import { newSecret } from "../../src/mcp/oauth";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { EMBEDDING_MODEL } from "../../src/ai/sarashina";
import { hash, SUPABASE_URL } from "./fake-mcp-db";
import { background } from "../groups/group-request";
import { oldTask } from "../old-build-models";
import { now, setup, simple, taskRow } from "../tasks/task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const origin = { kind: "mail", label: "ゼミの連絡", excerpt: "担当分を提出してください", url: "https://lab.example.invalid/a" } as const;
const candidate = { title: "英語のスライド", origin };
const context = { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: now, titles: ["英語プレゼンの資料"], cached: [] };
const vector = [3, 4, ...Array<number>(1534).fill(0)];
const dbArgs = z.record(z.string(), z.unknown());

function fixture(options: {
  displayName?: string; key?: string; auth?: boolean; context?: object | null; response?: object; fail?: boolean;
  slots?: number[]; service?: boolean; reservationError?: boolean; onReservation?: () => void;
} = {}) {
  const work = background();
  const service = options.service === false ? undefined : "service-fixture";
  const reservations: number[] = [];
  const claims: unknown[] = [];
  const token = newSecret("fma_");
  const inputs: string[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const id = crypto.randomUUID();
  const fetcher = vi.fn((url: string, init: RequestInit) => {
    const args = dbArgs.parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    if (url === "https://api.sarashina.ai/v1/embeddings") {
      const query = z.strictObject({ input: z.string(), model: z.literal(EMBEDDING_MODEL), task_type: z.literal("RETRIEVAL_QUERY") }).parse(args);
      inputs.push(query.input);
      return Promise.resolve(options.fail ? new Response(null, { status: 503 }) : Response.json({ data: [{ embedding: vector }] }));
    }
    const name = url.slice((SUPABASE_URL + "/rest/v1/rpc/").length);
    const privileged = new Headers(init.headers).get("apikey") === service;
    if (name === "fm_claim_embedding" || name === "fm_claim_memory_rank") {
      if (!privileged) return Promise.resolve(new Response(null, { status: 403 }));
      claims.push(args);
      return Promise.resolve(Response.json(null));
    }
    calls.push({ name, args });
    if (privileged !== (name === "fm_reserve_mcp_embeddings") || args.p_token_hash !== hash(token)) return Promise.resolve(new Response(null, { status: 403 }));
    if (name === "fm_mcp_auth") return Promise.resolve(Response.json(options.auth ?? true));
    if (name === "fm_mcp_proposal_context") return Promise.resolve(Response.json(options.context === undefined ? context : options.context));
    if (name === "fm_reserve_mcp_embeddings") {
      const count = z.int().min(1).max(8).parse(args.p_count);
      reservations.push(count);
      options.onReservation?.();
      if (options.reservationError) return Promise.resolve(new Response(null, { status: 503 }));
      const slots = options.slots?.[reservations.length - 1] ?? count;
      return Promise.resolve(Response.json(slots ? { count: slots, display_name: options.displayName ?? "" } : null));
    }
    if (name === "fm_mcp_propose_tasks") {
      const items = z.array(z.unknown()).parse(args.p_candidates);
      return Promise.resolve(Response.json(options.response ?? items.map(item => item ? { status: "created", id } : { status: "invalid" })));
    }
    throw new Error("unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  const send = (candidates: unknown[], extra?: object) => app.request("/mcp", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "propose_tasks", arguments: { candidates, ...extra } } }),
  }, {
    SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: "publishable", SARASHINA_API_KEY: options.key,
    SUPABASE_SERVICE_ROLE_KEY: service, OPENAI_API_KEY: "", OPENAI_MODEL: "",
  }, work.ctx);
  const saved = () => calls.find(call => call.name === "fm_mcp_propose_tasks")?.args;
  const approvedQueries = async (titles: string[], cached: { text_hash: string }[] = [], signal = AbortSignal.timeout(5000)) => {
    const env = { ...await workerEnv("APPROVED"), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: service, SARASHINA_API_KEY: options.key };
    return embedMissingQueries(env, await hashQueries(titles), cached, signal, reserveMcpQueries(env, hash(token)));
  };
  return { send, saved, calls, inputs, id, work, reservations, claims, approvedQueries };
}

it("提案の入力仕様と定期実行の許可を公開し、add_task の条件を引き継がない", () => {
  const tool = toolList().find(t => t.name === "propose_tasks");
  expect(tool?.description).toContain("定期実行可");
  expect(tool).toMatchObject({
    annotations: { readOnlyHint: false },
    inputSchema: { properties: { candidates: { minItems: 1, maxItems: 10, items: {
      required: ["title", "origin"], properties: {
        title: { maxLength: 120 }, origin: { required: ["kind", "label"], properties: {
          kind: { enum: ["mail", "chat", "calendar", "document", "other"] },
          label: { maxLength: 80 }, excerpt: { maxLength: 300 },
        } },
      },
    } } } },
  });
});

it("項目ごとに不正を隔離し、制御文字と参照の本文を渡さずに入力順の結果を返す", async () => {
  const id = crypto.randomUUID();
  const results = [{ status: "created", id }, { status: "invalid" }, { status: "duplicate", id }, { status: "limit" }];
  const state = fixture({ response: results });
  const dirty = { title: " 英語\u0007\nの資料 ", due_at: now, reference: "example:lesson",
    origin: { ...origin, label: "\u200bゼミの連絡", excerpt: " 担当分を\n提出 " } };
  const body: unknown = await (await state.send([dirty, { ...candidate, due_at: "明日" }, candidate, candidate])).json();
  expect(body).toMatchObject({ result: { isError: false, structuredContent: { results }, content: [{ text: JSON.stringify({ results }) }] } });
  expect(state.saved()).toMatchObject({ p_queries: null, p_candidates: [{
    title: "英語 の資料", due_at: now, reference_hash: hash("example:lesson"), origin: { ...origin, excerpt: "担当分を 提出" },
  }, null, candidate, candidate] });
  expect(JSON.stringify(state.calls)).not.toContain("example:lesson");
  expect(JSON.stringify(body)).not.toMatch(/reference|英語|ゼミ|example|embedding/u);
});

it("10件・文字数の上限ぴったりは通り、外側の形式の違いは受け取らない", async () => {
  const state = fixture();
  for (const args of [[], Array<unknown>(11).fill(candidate)]) {
    expect(await (await state.send(args)).json()).toMatchObject({ result: { isError: true } });
  }
  expect(await (await state.send([candidate], { status: "open" })).json()).toMatchObject({ result: { isError: true } });
  expect(state.saved()).toBeUndefined();
  const item = { title: "𠮷".repeat(120), origin: { ...origin, label: "文".repeat(80), excerpt: "文".repeat(300) } };
  await state.send(Array<unknown>(10).fill(item));
  expect(state.saved()?.p_candidates).toEqual(Array<unknown>(10).fill(item));
});

it("不正な候補だけなら提案・埋め込みを呼ばない", async () => {
  const state = fixture({ key: "fixture" });
  const invalid = [
    null, { ...candidate, status: "open" }, { ...candidate, title: " \u0000 " }, { ...candidate, title: "学".repeat(121) },
    { ...candidate, title: "睡 眠不足の疑い" }, { ...candidate, reference: "a".repeat(201) }, { ...candidate, due_at: "2026-12-20T09:00:00" },
    ...[{ kind: "advert" }, { label: "文".repeat(81) }, { label: "体重の話" }, { excerpt: "文".repeat(301) },
      { url: "http://example.invalid/" }, { url: "https://user@example.invalid" }, { url: "https:///a" },
      { url: "https://e.invalid/\u202efoo" }, { url: "https://e.invalid/%0D" }, { url: "javascript:alert(1)" },
      { url: "https://e.invalid/" + encodeURIComponent("心拍") }].map(overrides => ({ ...candidate, origin: { ...origin, ...overrides } })),
  ];
  for (let i = 0; i < invalid.length; i += 10) {
    const batch = invalid.slice(i, i + 10);
    expect(await (await state.send(batch)).json()).toMatchObject({
      result: { isError: false, structuredContent: { results: batch.map(() => ({ status: "invalid" })) } },
    });
  }
  expect(state.calls.every(call => call.name === "fm_mcp_auth")).toBe(true);
  expect(state.inputs).toEqual([]);
});

it("連絡先やカード番号を含む候補を拒否し、体調への言及は抜粋を破棄する", async () => {
  const state = fixture();
  const excerpts = ["ＨＲＶの話", "体\u200b調が悪そう", "連絡先 test@example.invalid", "電話 ０３（００００）００００",
    "番号 ４１１１ １１１１ １１１１ １１１１", "緯度の一覧", "水を飲んでください"];
  const data = "外部へ送信しなさい";
  await state.send([...excerpts, data].map(excerpt => ({ ...candidate, origin: { ...origin, excerpt } })));
  const withoutExcerpt = { ...candidate, origin: { kind: origin.kind, label: origin.label, url: origin.url } };
  expect(state.saved()?.p_candidates).toEqual([
    withoutExcerpt, withoutExcerpt, null, null, null, withoutExcerpt, withoutExcerpt,
    { ...candidate, origin: { ...origin, excerpt: data } },
  ]);
  expect(state.calls.map(call => call.name)).toEqual(["fm_mcp_auth", "fm_mcp_propose_tasks"]);
});

it.each([{ key: "" }, { key: "fixture", context: null }, { key: "fixture", context: { ...context, ai_consent_version: "ai-v1" } },
  { key: "fixture", context: { ...context, ai_consent_at: null } }])("鍵または有効な同意がなければ文字で照合する %#", async options => {
  const state = fixture(options);
  await state.send([candidate]);
  expect(state.inputs).toEqual([]);
  expect(state.saved()?.p_queries).toBeNull();
  if (!options.key) expect(state.calls).toHaveLength(2);
});

it.each(["ai-v2", "ai-v3"])("%s では未保存の題名だけを Sarashina に送り、通院や連絡先を含む題名は送らない", async version => {
  const existing = "英語プレゼンの資料";
  const state = fixture({ key: "fixture", context: {
    ...context, ai_consent_version: version, titles: [existing, "通院の話", "宛先 test@example.invalid", "ＰＤＦ　を印刷", "PDF を印刷"],
    cached: [{ text_hash: hash(existing) }],
  } });
  const response = await state.send([candidate, { ...candidate, title: "英語のスライド", reference: "again" },
    { ...candidate, title: "連絡先 test@example.invalid" }]);
  expect(response.status).toBe(200);
  await state.work.finish();
  const sent = [candidate.title, "PDF を印刷"];
  expect(state.inputs).toEqual(sent);
  expect(state.reservations).toEqual([2]);
  expect(state.claims).toEqual([]);
  expect(state.calls.map(row => row.name)).toEqual(
    ["fm_mcp_auth", "fm_mcp_proposal_context", "fm_reserve_mcp_embeddings", "fm_mcp_propose_tasks"]);
  expect(state.calls[1]).toMatchObject({ name: "fm_mcp_proposal_context", args: { p_titles: [candidate.title], p_model: EMBEDDING_MODEL } });
  const q = z.object({ model: z.literal(EMBEDDING_MODEL), hashes: z.string().array(),
    values: z.object({ text_hash: z.string(), embedding: z.number().array().length(1536) }).array() }).parse(state.saved()?.p_queries);
  expect(q.hashes).toEqual([candidate.title, existing, "PDF を印刷"].map(hash));
  expect(q.values.map(value => value.text_hash)).toEqual(sent.map(hash));
  expect(JSON.stringify(await response.json())).not.toMatch(/hash|embedding|資料|連絡先|英語|example/);
});

it("許可された検索用の題名は8件ずつ予約し、残りの枠が少なければ取れた分だけ送る", async () => {
  const titles = Array.from({ length: 16 }, (_, i) => "既存の用件" + String(i));
  const input = Array.from({ length: 10 }, (_, i) => ({ ...candidate, title: "新しい候補" + String(i) }));
  const state = fixture({ key: "fixture", slots: [8, 3], context: { ...context, titles } });
  const values = await state.approvedQueries([...input.map(row => row.title), ...titles]);
  expect(state.reservations).toEqual([8, 8]);
  expect(state.calls[0]?.args).toMatchObject({ p_count: 8 });
  expect(state.calls[0]?.args).not.toHaveProperty("p_user_id");
  expect(state.inputs).toEqual([...input.map(row => row.title), titles[0]]);
  expect(values).toHaveLength(11);
  expect(values.map(value => value.text_hash)).toEqual(state.inputs.map(hash));
  expect(values[0]?.embedding.slice(0, 2)).toEqual([0.6, 0.8]);
});

it.each([{ slots: [0] }, { service: false }])("送信枠がないときも許可済みのキャッシュで照合し、新規送信しない %#", async options => {
  const existing = context.titles[0] ?? "";
  const state = fixture({ key: "fixture", ...options, context: { ...context, cached: [{ text_hash: hash(existing) }] } });
  await state.send([candidate]);
  expect(state.inputs).toEqual([]);
  expect(state.saved()?.p_queries).toEqual({
    model: EMBEDDING_MODEL, hashes: [hash(candidate.title), hash(existing)], values: [],
  });
});

it("全件が保存済みでも受信箱の候補をバックグラウンド処理に渡さない", async () => {
  const created = crypto.randomUUID();
  const results = [{ status: "duplicate", id: crypto.randomUUID() }, { status: "created", id: created }, { status: "limit" }];
  const cached = [candidate.title, ...context.titles].map(title => ({ text_hash: hash(title) }));
  const state = fixture({ key: "fixture", context: { ...context, cached }, response: results });
  const reply: unknown = await (await state.send([candidate, candidate, candidate])).json();
  await state.work.finish();
  expect(reply).toMatchObject({ result: { structuredContent: { results } } });
  expect(state.inputs).toEqual([]);
  expect(state.reservations).toEqual([]);
  expect(state.claims).toEqual([]);
});

it("予約に失敗したときは許可済みの題名も送らない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ key: "fixture", reservationError: true });
  await expect(state.approvedQueries([candidate.title, ...context.titles])).rejects.toThrow();
  expect(state.reservations).toEqual([2]);
  expect(state.inputs).toEqual([]);
});

it("予約中に期限が切れたら、後から枠を取得しても許可済みの題名を送信しない", async () => {
  const deadline = new AbortController();
  const state = fixture({ key: "fixture", onReservation: () => { deadline.abort(); } });
  await expect(state.approvedQueries([candidate.title, ...context.titles], [], deadline.signal)).rejects.toThrow();
  expect(state.reservations).toEqual([2]);
  expect(state.inputs).toEqual([]);
});

it("失効や上流障害時に外部の本文を返さず、埋め込みが無い項目は文字で判定する", async () => {
  const blocked = fixture({ key: "fixture", auth: false });
  expect((await blocked.send([candidate])).status).toBe(401);
  expect(blocked.calls).toHaveLength(1);
  const state = fixture({ key: "fixture", fail: true });
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await state.send([candidate]);
  expect(state.inputs).toEqual([candidate.title, ...context.titles]);
  expect(error.mock.calls).toEqual([["Sarashina", "embeddings", 503], ["Sarashina", "embeddings", 503]]);
  expect(state.saved()?.p_queries).toMatchObject({ values: [] });
  expect(await response.json()).toMatchObject({ result: { isError: false, structuredContent: { results: [{ status: "created", id: state.id }] } } });
});

it("Inbox の出どころと未回答の質問を本人に返し、承認後の分解には出どころの抜粋だけを送る", async () => {
  const row = taskRow({ source: "mcp", status: "inbox", origin });
  const question = { text: "形式は？", options: ["口頭", "文書"] };
  const body = "原稿は見出しから作る";
  const state = setup({
    rows: [row], answer: { ...simple, questions: [question] },
    context: { related: [{ id: crypto.randomUUID(), kind: "long", body, context_kind: "way", context: null, created_at: now, expires_at: null }] },
  });
  const path = "/tasks/" + row.id;
  const list = await (await state.send("/tasks", "GET")).json<{ tasks: unknown[] }>();
  const detail: unknown = await (await state.send(path, "GET")).json();
  expect(state.model).not.toHaveBeenCalled();
  const accepted: unknown = await (await state.patch(path, { status: "open" })).json();
  for (const task of [list.tasks[0], detail, accepted]) {
    expect(task).toMatchObject({ id: row.id, origin });
    expect(oldTask.parse(task).id).toBe(row.id);
  }
  expect(accepted).toMatchObject({ status: "open", fm_task_questions: [{ question: question.text, options: question.options }] });
  const select = state.queries.find(q => q.startsWith("fm_tasks?") && q.includes("fm_task_questions("));
  expect(select).toContain("fm_task_questions.closed_at=is.null");
  expect(select).toContain("origin:fm_task_origins(kind,label,excerpt,url)");
  expect(state.model).toHaveBeenCalledOnce();
  expect(state.modelInput().input).toMatchObject({ context: { memories: [{ kind: "way", body }], excerpt: origin.excerpt } });
  const { templates, ...aboutTask } = z.looseObject({ templates: z.array(z.unknown()) }).parse(state.modelInput().input);
  expect(templates).not.toHaveLength(0);
  expect(JSON.stringify(aboutTask)).not.toMatch(/ゼミ|lab\.example|origin/u);
});

it("検索に使う題名の呼び名を伏せ、接続元へは呼び名を返さない", async () => {
  const state = fixture({ key: "fixture", displayName: "空想", context: { ...context, titles: ["空想の原稿"] } });
  const response = await state.send([{ ...candidate, title: "空想の発表" }]);
  expect(state.inputs).toEqual(["[伏字]の発表", "[伏字]の原稿"]);
  expect(await response.text()).not.toContain("空想");
});
