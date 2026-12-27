import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { contextByIds } from "../../src/memory/context-items";
import { Db } from "../../src/db";
import { app } from "../../src/index";
import { newSecret } from "../../src/mcp/oauth";
import { containsPersonalData } from "../../src/ai/personal-data";
import { canSendToSarashina, embed } from "../../src/ai/sarashina";
import { hash, SUPABASE_URL } from "../mcp/fake-mcp-db";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const person = "氏\u200b名：架空　例子";
const mail = "ｆｉｘ\u200bｔｕｒｅ＠ｅｘａｍｐｌｅ．ｉｎｖａｌｉｄ";
const id = "00000000-0000-4000-8000-000000000000";
const privateText = [
  person, "本 名 は 架空例子", "お名前：カクウ レイコ", "担当者名=架空例子", "担当：架空例子", "架空例子さんに渡す", "架空　例子 に送る",
  "Ｆｕｌｌ　ｎａｍｅ：ｔｅｓｔ　ｆｉｘｔｕｒｅ",
  mail, "連絡先 fixture @ example.invalid", "０５０ー００００ー００００", "＋８１（０）３−００００−００００",
  "自宅住所：架空荘", "住まいは架空市例町", "住所 架空市例町", "自宅は架空市", "架空町１−２−３", "000 Example Road", "ｌａｔ＝０．１",
  id, id.replaceAll("-", ""), "ｕｓｅｒ＿ｉ\u200bｄ＝fixture", "内部ＩＤ：例示０１", "taskId: item-42", "user_id fixture",
  "認証コード：００００００", "ＡＰＩ キー：例示", "Bearer fixture", "password=fixture", "fma_" + "x".repeat(43),
  "service_role_key=fixture", "hmac_key: fixture", "secret_key=fixture", "token_key=fixture",
  "ＡＰＩ＿ＫＥＹ　ｆｉｘｔｕｒｅ", "パスワード 仮の値", "ＢＥＡＲＥＲ　ａｂｃ", "ＨＲＶ（４８ｍｓ）", "ＨＲ　７４",
  "https://example.invalid/?q=fixture%40example.invalid",
  "fixture％４\u200b０example.invalid", "user_id\u200bfixture",
  "血圧 １２０／８０", "７０拍／分", "ＳｐＯ２：９８％", "ＨＲ\u200bＶ ４８ｍｓ", "９０ mg/dL", "３７．５℃",
  "昨日は5時間睡眠", "今日は6,500歩", "血中酸素濃度97%", "血圧の測定値は120、80",
  "resting HR 74", "measured ＨＲ： ７４", "baseline HR = 74", "今日のHR 74", "resting HR(74)",
];
const ordinary = [
  "ゼミの発表準備", "12月28日10時提出", "動画を10分編集", "２０２６－１２－２８ １０：００提出",
  "自宅は集中しやすい", "図書館の2号館", "新仕様の整理", "担当者が決まった", "動画 編集",
];
const origin = { kind: "document", label: "ゼミ資料" };
const candidate = { title: ordinary[0], origin };
const project = { kind: "project", statement: ordinary[0], basis: "user_said" };
const invalid = { status: "invalid" };
const vector = { data: [{ embedding: Array<number>(1536).fill(1) }] };

it.each([
  "送付先はFicta Exemplar", "Fic\u200bta Exemplarと打合せ", "Ficta\u200bExemplar", "ＦＩＣＴＡ　ＥＸＥＭＰＬＡＲ",
  "Ficta D. Exemplar", "https://example.invalid/?q=Ficta+Exemplar", "Ficta\u0007Exemplar",
])("英字の大文字や区切りだけで人名と決めない %#", text => {
  expect(containsPersonalData(text)).toBe(false);
});

function connection() {
  const requests: { name: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const name = url.split("/").at(-1) ?? "";
    if (name === "fm_mcp_auth") return Promise.resolve(Response.json(true));
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().parse(init.body)));
    requests.push({ name, body });
    if (name === "fm_mcp_proposal_context") return Promise.resolve(Response.json({
      ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: "2026-12-01T00:00:00Z", titles: [person, mail], cached: [],
    }));
    if (name === "fm_reserve_mcp_embeddings") return Promise.resolve(Response.json({ count: body.p_count, display_name: "" }));
    if (name === "embeddings") return Promise.resolve(Response.json(vector));
    if (name === "fm_mcp_intake_memories") return Promise.resolve(Response.json({ memories: [], schedules: [] }));
    if (name === "fm_mcp_context_gaps") return Promise.resolve(Response.json({
      undated: [person, ordinary[0]], unsized: [mail],
      known: { evening: true, time: true, place: true, way: true, project: true },
    }));
    if (name === "fm_mcp_attach_preparation") return Promise.resolve(Response.json({ status: "saved" }));
    return Promise.resolve(Response.json(z.unknown().array().parse(body.p_candidates ?? body.p_items)
      .map(item => item ? { status: "limit" } : invalid)));
  });
  const call = async (name: string, args: object) => {
    const response = await app.request("/mcp", {
      method: "POST", headers: { Authorization: "Bearer " + newSecret("fma_"), "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }, { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture", SARASHINA_API_KEY: "fixture" });
    return z.object({ result: z.object({ isError: z.boolean(), content: z.unknown(), structuredContent: z.unknown().optional() }) })
      .parse(await response.json()).result;
  };
  return { call, requests };
}

it.each(privateText)("個人情報は候補・背景・埋め込みのどの入口でも外に渡さない %#", async value => {
  const { call, requests } = connection();
  const blocked = { isError: false, structuredContent: { results: [invalid] } };
  const task = await call("propose_tasks", { candidates: [{ ...candidate, title: value }] });
  const context = await call("share_context", { items: [{ ...project, statement: value }] });
  const direct = await call("add_task", { title: value });
  expect(task).toMatchObject(blocked);
  expect(context).toMatchObject(blocked);
  expect(direct.isError).toBe(true);
  expect(JSON.stringify([task, context, direct])).not.toContain(value);
  for (const kind of ["RETRIEVAL_QUERY", "RETRIEVAL_DOCUMENT"] as const) {
    expect(await embed({ SARASHINA_API_KEY: "fixture" }, value, kind, new AbortController().signal)).toBeUndefined();
  }
  expect(requests).toEqual([]);
});

it("出どころ・参照・構造化した場所のどれで検出しても項目全体を拒否する", async () => {
  const { call, requests } = connection();
  const candidates = [
    { ...candidate, reference: id },
    ...[{ label: person }, { excerpt: mail }, { excerpt: "心拍 70bpm" }, { url: "https://example.invalid/?token=fixture" },
      { url: "https://example.invalid/" + encodeURIComponent(encodeURIComponent(mail)) }]
      .map(change => ({ ...candidate, origin: { ...origin, ...change } })),
  ];
  const items = [
    { ...project, reference: "user_id=fixture" }, { ...project, evidence: mail }, { ...project, evidence: "血圧120/80" },
    { ...project, evidence: "昨日は5時間睡眠" }, { ...project, evidence: "血中酸素濃度97%" },
    { ...project, kind: "preference", structured: {
      contextKind: "place", context: { place: "away", name: "氏名：架空例子", stance: "suits", load: "any" },
    } },
  ];
  expect((await call("propose_tasks", { candidates })).structuredContent).toEqual({ results: candidates.map(() => invalid) });
  expect((await call("share_context", { items })).structuredContent).toEqual({ results: items.map(() => invalid) });
  for (const input of [{ summary: person }, { summary: "資料", links: ["https://example.invalid/?address=fixture"] }]) {
    const result = await call("attach_preparation", { task_id: id, ...input });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/架空|fixture|example/u);
  }
  expect(requests).toEqual([]);
});

it("公開資料のファイル名と下準備の対象 ID は、それぞれ許可された欄で扱える", async () => {
  const { call, requests } = connection();
  const links = ["https://example.invalid/slides?filename=sample.pdf"];
  const result = await call("attach_preparation", { task_id: id, summary: "資料の見出しを整理", links });
  expect(result.structuredContent).toEqual({ status: "saved" });
  expect(requests).toMatchObject([{ name: "fm_mcp_attach_preparation", body: { p_task: id, p_links: links } }]);
});

it("混在時も安全な項目だけを照合し、通常の時刻と作業時間をそのまま渡す", async () => {
  const { call, requests } = connection();
  const candidates = ordinary.map(title => ({ title, origin }));
  const items = ordinary.map(statement => ({ ...project, statement }));
  const task = await call("propose_tasks", { candidates: [
    { title: "処理対象外", origin: { ...origin, excerpt: mail } }, ...candidates.map((item, n) => ({ ...item, reference: "task-research-" + String(n) })),
  ] });
  const context = await call("share_context", { items: [...items, { ...project, evidence: person }] });
  expect(task.structuredContent).toEqual({ results: [invalid, ...candidates.map(() => ({ status: "limit" }))] });
  expect(context.structuredContent).toEqual({ results: [...items.map(() => ({ status: "limit" })), invalid] });
  const titles = ordinary.map(title => title.normalize("NFKC"));
  expect(requests.find(r => r.name === "fm_mcp_proposal_context")?.body.p_titles).toEqual(titles);
  expect(requests.filter(r => r.name === "embeddings").map(r => r.body.input)).toEqual(titles);
  expect(requests.find(r => r.name === "fm_mcp_propose_tasks")?.body).toMatchObject({
    p_candidates: [null, ...candidates.map((item, n) => ({ ...item, reference_hash: hash("task-research-" + String(n)) }))],
    p_queries: { hashes: titles.map(hash), values: titles.map(title => ({ text_hash: hash(title) })) },
  });
  expect(requests.find(r => r.name === "fm_mcp_share_context")?.body.p_items).toMatchObject(items.slice(0, 8));
  expect(JSON.stringify(requests)).not.toMatch(/処理対象外|架空|ｆｉｘ/u);
  expect(ordinary.every(canSendToSarashina)).toBe(true);
});

it("既存の題名を含む質問も、個人情報を接続元に返さない", async () => {
  const { call } = connection();
  const result = await call("get_context_request", {});
  expect(result.structuredContent).toMatchObject({ questions: [{ question: "「ゼミの発表準備」の締切はいつですか。" }] });
  expect(JSON.stringify(result)).not.toMatch(/架空|ｆｉｘ/u);
});

it("以前の構造化データは本人用の読み出しで引き続き扱える", async () => {
  const structured = { contextKind: "place", context: { place: "away", name: "氏名：架空例子", stance: "suits", load: "any" } };
  const db = new Db(SUPABASE_URL, "fixture", "fixture", () => Promise.resolve(Response.json([{
    id, kind: "preference", statement: "図書館なら進む", basis: "user_said", source: "mcp", source_label: null,
    evidence: null, structured, status: "accepted", expires_at: null,
  }])));
  expect(await contextByIds(db, [id])).toMatchObject([{ id, structured, status: "accepted" }]);
});
