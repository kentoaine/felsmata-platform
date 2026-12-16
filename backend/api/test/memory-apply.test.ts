import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../src/hash";
import { AI_CONSENT_VERSION } from "../src/routes/profile";
import { fakeScheduler } from "./fake-scheduler";
import { fakeDb, request } from "./group-request";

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
const document = z.strictObject({ task_type: z.literal("RETRIEVAL_DOCUMENT"), model: z.literal(model), input: z.string() });
const saved = z.strictObject({ p_memory_id: z.uuid(), p_body_hash: z.string(), p_model: z.literal(model), p_embedding: z.number().array() });
const page = z.object({ p_call_id: z.literal(callId), p_model: z.literal(model), p_offset: z.int(), p_limit: z.int() });

function fixture(options: {
  consent?: string | null; key?: string; missing?: typeof approved; conflict?: boolean;
  failure?: string; status?: number; abort?: AbortController;
} = {}) {
  const missing = options.missing ?? approved;
  const calls: { name: string; body: unknown; signal?: AbortSignal | null; query: URLSearchParams }[] = [];
  fakeDb().mockImplementation((url, init) => {
    const name = url.pathname.split("/").at(-1) ?? "";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ name, body, signal: init.signal, query: url.searchParams });
    if (options.failure === name) return new Response(null, { status: options.status ?? 503 });
    switch (name) {
      case "fm_calls":
        return Response.json([{ id: callId, kind: "manual", conversation_id: null, started_at: now, ended_at: null, summary: "" }]);
      case "fm_call_items": return Response.json(url.searchParams.has("accepted") ? [] : items);
      case "fm_apply_call_review": return Response.json(options.conflict ? null : acceptedIds.length);
      case "fm_profiles": return Response.json([{
        ai_consent_at: now, ai_consent_version: options.consent === undefined ? AI_CONSENT_VERSION : options.consent,
      }]);
      case "fm_missing_memory_embeddings": {
        const { p_offset, p_limit } = page.parse(body);
        return Response.json(missing.slice(p_offset, p_offset + p_limit));
      }
      case "embeddings":
        options.abort?.abort();
        return Response.json({ data: [{ embedding: [3, 4, ...Array<number>(1534).fill(0)] }] });
      case "fm_save_memory_embedding": return Response.json(true);
      case "completions": return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] });
      default: return Response.json([]);
    }
  });
  const bindings = { ...fakeScheduler().bindings, SARASHINA_API_KEY: options.key ?? "fixture", OPENAI_API_KEY: "fixture", OPENAI_MODEL: "test" };
  const sent = (name: string) => calls.filter(call => call.name === name);
  const post = (path: string, body: object) => request("POST", `/v1/calls/${callId}/${path}?supportsMemoryChanges=true`, body, { bindings });
  return {
    calls, sent, post,
    inputs: () => sent("embeddings").map(call => document.parse(call.body).input),
    async apply() {
      const response = await post("apply", { acceptedIds });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ applied: 3, decomposed: 0, decomposeFailed: [] });
    },
  };
}

it("終了時は鍵と同意があっても、確認前の文を Sarashina に渡さない", async () => {
  const state = fixture();
  const response = await state.post("finish", { noted: [{ group: "memory", title: "未承認の候補" }] });
  expect(response.status).toBe(200);
  expect(state.sent("completions")).toHaveLength(1);
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_missing_memory_embeddings")).toHaveLength(0);
  expect(state.sent("fm_memories").find(call => call.query.has("or"))?.query.get("limit")).toBe("40");
});

it("承認が衝突したときは後追い分も送らない", async () => {
  const state = fixture({ conflict: true });
  expect((await state.post("apply", { acceptedIds })).status).toBe(409);
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_profiles")).toHaveLength(0);
});

it("反映後に同意を確認し、追加・更新・従来形式の本文を1件ずつ直列で保存する", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const state = fixture();
  await state.apply();
  expect(state.sent("fm_apply_call_review")[0]?.body).toMatchObject({
    p_item_ids: acceptedIds, p_memories: [{ item_id: acceptedIds[2], kind: "long", body: "従来の形式の事実" }],
  });
  expect(state.sent("fm_profiles")[0]?.query.get("select")).toBe("ai_consent_version,ai_consent_at");
  const chain = state.calls.filter(call => !["fm_call_items", "fm_tasks"].includes(call.name));
  expect(chain.map(call => call.name)).toEqual([
    "fm_apply_call_review", "fm_profiles", "fm_missing_memory_embeddings",
    ...approved.flatMap(() => ["embeddings", "fm_save_memory_embedding"]),
  ]);
  expect(timeout.mock.calls.filter(([ms]) => ms === 5000)).toHaveLength(1);
  const signal = chain[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(chain.slice(1).every(call => call.signal === signal)).toBe(true);
  expect(state.inputs()).toEqual(approved.map(row => row.body));
  const writes = state.sent("fm_save_memory_embedding").map(call => saved.parse(call.body));
  expect(writes.map(write => write.p_memory_id)).toEqual(approved.map(row => row.id));
  expect(writes.map(write => write.p_body_hash)).toEqual(await Promise.all(approved.map(row => sha256Hex(row.body))));
  for (const write of writes) expect(write.p_embedding.slice(0, 2)).toEqual([0.6, 0.8]);
});

it("対象外の文で1ページを超えても、送れる後追い分を含め最大8件で止める", async () => {
  const blocked = Array.from({ length: 70 }, (_, i) => fact(i % 2 ? "体調の記録" : "連絡先 a@example.invalid"));
  const backlog = Array.from({ length: 10 }, (_, i) => fact("過去の教材" + String(i)));
  const state = fixture({ missing: [...blocked, ...approved, ...backlog] });
  await state.apply();
  expect(state.sent("fm_missing_memory_embeddings").map(call => page.parse(call.body).p_offset)).toEqual([0, 64]);
  expect(state.inputs()).toEqual([...approved, ...backlog.slice(0, 5)].map(row => row.body));
  expect(state.sent("fm_save_memory_embedding")).toHaveLength(8);
});

it.each([{ key: "" }, { consent: null }, { consent: "ai-v1" }, { missing: [fact("服薬"), fact("架空町1-2-3")] }])(
  "鍵なし・未同意・対象外なら送らず反映を返す %#", async options => {
    const state = fixture(options);
    await state.apply();
    expect(state.inputs()).toEqual([]);
    if ("key" in options) expect(state.sent("fm_profiles")).toHaveLength(0);
    if (!("missing" in options)) expect(state.sent("fm_missing_memory_embeddings")).toHaveLength(0);
  },
);

it.each(["fm_profiles", "fm_missing_memory_embeddings", "fm_save_memory_embedding", "embeddings"])(
  "%s の障害で打ち切り、反映の結果は変えない", async failure => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fixture({ failure });
    await state.apply();
    expect(state.inputs()).toHaveLength(["embeddings", "fm_save_memory_embedding"].includes(failure) ? 1 : 0);
  },
);

it.each([429, 403])("HTTP %i のあとの文は送らず、反映は成功する", async status => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ failure: "embeddings", status });
  await state.apply();
  expect(state.inputs()).toHaveLength(1);
  expect(state.sent("fm_save_memory_embedding")).toHaveLength(0);
});

it("5秒の期限を過ぎた応答を保存せず、次の文を送らない", async () => {
  const abort = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ abort });
  await state.apply();
  expect(timeout).toHaveBeenCalledWith(5000);
  expect(state.inputs()).toHaveLength(1);
  expect(state.sent("fm_save_memory_embedding")).toHaveLength(0);
});
