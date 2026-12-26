import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as checkedOutput from "../../src/ai/checked-output";
import type { TaskWithTree } from "../../src/models";
import { cases, pastTasks, removedActions, type EvalCase } from "./decomposition-eval-cases";
import { gradeDecomposition } from "./decomposition-eval-quality";
import { action, modelResult, setup, simple } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * 文脈なし・ありで OpenAI に送る本文を比べる。DECOMPOSITION_EVAL_DIR を指定すると、
 * Chat Completions にそのまま送れる JSON と差分の一覧をそのフォルダへ書き出す。
 */
const outDir = process.env.DECOMPOSITION_EVAL_DIR;
const deployedModel = /^OPENAI_MODEL = "(.+)"$/mu.exec(readFileSync(join(import.meta.dirname, "../../wrangler.toml"), "utf8"))?.[1];
const request = z.object({
  model: z.string(),
  messages: z.tuple([
    z.object({ role: z.literal("system"), content: z.string() }), z.object({ role: z.literal("user"), content: z.string() }),
  ]),
  response_format: z.object({ type: z.literal("json_schema"), json_schema: z.object({ name: z.string(), strict: z.literal(true), schema: z.unknown() }) }),
});

function replay(directory: string, name: string) {
  let missing: string | undefined;
  let sent = 0;
  function exchange(url: string, init: RequestInit) {
    if (url !== "https://api.openai.com/v1/chat/completions" || typeof init.body !== "string") throw new Error("unexpected request");
    if (missing) return Promise.resolve(modelResult({}));
    const base = name + (sent++ ? ".repair" : "");
    const input = join(directory, base + ".json");
    const response = join(directory, base + ".response.json");
    const text = JSON.stringify(JSON.parse(init.body), null, 2) + "\n";
    if (existsSync(response)) {
      if (!existsSync(input) || readFileSync(input, "utf8") !== text) throw new Error("評価用の入力と応答の組が違います");
      return Promise.resolve(Response.json(JSON.parse(readFileSync(response, "utf8"))));
    }
    writeFileSync(input, text);
    missing = base + ".response.json";
    return Promise.resolve(modelResult({}));
  }
  return { exchange, pending: () => missing };
}

const files = outDir ? (name: string) => replay(outDir, name) : undefined;
const problems = z.object({ violations: z.array(z.object({ code: z.string(), path: z.string() })) });
const retry = z.object({ messages: z.tuple([z.unknown(), z.unknown(), z.object({ content: z.string() })]) });

async function sentRequest(item: EvalCase, withContext: boolean, name: string, source = files) {
  const categoryId = crypto.randomUUID();
  const state = setup({
    rows: structuredClone(pastTasks),
    env: { OPENAI_MODEL: process.env.OPENAI_MODEL ?? deployedModel ?? "" },
    context: withContext ? {
      related: item.related, categories: [{ name: item.category }], archived: removedActions,
      answers: item.answers,
    } : { consent: false },
  });
  const generation = source?.(name);
  if (generation) state.model.mockImplementation(generation.exchange);
  const checked = vi.spyOn(checkedOutput, "askChecked");
  const response = await state.post("/tasks", { ...item.task, categoryId });
  expect(response.status).toBe(201);
  const failed = state.model.mock.results.find(attempt => attempt.type === "throw");
  if (failed?.value instanceof Error) throw failed.value;
  const calls = state.model.mock.calls.filter(([url]) => url === "https://api.openai.com/v1/chat/completions");
  const raw = calls[0]?.[1].body;
  if (typeof raw !== "string") throw new Error("missing model call");
  const body = request.parse(JSON.parse(raw));
  const missing = generation?.pending();
  if (!source || missing) return { body, score: { status: "waiting", file: missing } };
  const task = await response.json<TaskWithTree>();
  const last = checked.mock.settledResults.at(-1);
  const second = calls[1]?.[1].body;
  const { context } = z.object({ context: z.record(z.string(), z.unknown()).optional() }).parse(JSON.parse(body.messages[1].content));
  const judge = source(name + ".judge");
  const result = await gradeDecomposition(item, task, context, body.model, judge.exchange);
  if (result.status === "generation_failed" && typeof second === "string" && last?.type === "fulfilled" && !last.value.ok) {
    const { messages } = retry.parse(JSON.parse(second));
    const initial = problems.parse(JSON.parse(messages[2].content)).violations;
    const repair = problems.parse(last.value).violations;
    return { body, score: { ...result, violations: { initial, repair } } };
  }
  const file = judge.pending();
  const score = file ? { status: "waiting", file } : result;
  return { body, score };
}

describe("分解の評価用の入力", () => {
  const summary: string[] = [];
  const scores: Record<string, unknown> = {};

  it.each(cases.map((item, index) => ({ ...item, index })))("$slug: 文脈は入力の context と指示文の追記だけを変える", async item => {
    const name = String(item.index + 1).padStart(2, "0") + "-" + item.slug;
    if (outDir) mkdirSync(outDir, { recursive: true });
    const plain = await sentRequest(item, false, name + ".without");
    const personal = await sentRequest(item, true, name + ".with");
    scores[name] = { without: plain.score, with: personal.score };
    const [plainSystem, plainUser] = plain.body.messages;
    const [system, user] = personal.body.messages;
    const input = z.looseObject({ context: z.record(z.string(), z.unknown()) }).parse(JSON.parse(user.content));
    const { context, ...rest } = input;
    expect(rest).toEqual(JSON.parse(plainUser.content));
    expect(system.content.startsWith(plainSystem.content + "\n")).toBe(true);
    expect(plainSystem.content).not.toContain("context");
    expect(personal.body.response_format).toEqual(plain.body.response_format);
    expect(context).toMatchObject({ category: item.category });
    expect(context.answers).toEqual(item.answers);
    expect(context.memories ?? []).toEqual(item.related.map(row => ({ kind: row.context_kind, body: row.body })));
    expect(JSON.stringify(context)).not.toMatch(/\d+\s*(?:分|時間)(?:くらい|ほど|かか)|体調|睡眠|緯度/u);
    summary.push(`## ${name}　${item.task.title}`, "", "文脈ありで加わる情報（context）", "", "```json",
      JSON.stringify(context, null, 2), "```", "");
  });

  it("全件の差分と採点結果をまとめる", () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(scores)).toHaveLength(cases.length);
    if (!outDir) return;
    writeFileSync(join(outDir, "scores.json"), JSON.stringify(scores, null, 2) + "\n");
    writeFileSync(join(outDir, "context-diff.md"), ["# 文脈なし・ありの入力の差", "", "架空のデータだけを使っている。", "", ...summary].join("\n"));
  });
});

it("分解が2回とも失敗したら各回のコードと場所だけを得点に残す", async () => {
  const item = cases.find(row => row.slug === "tax");
  if (!item) throw new Error("missing case");
  const exchange = vi.fn().mockResolvedValueOnce(modelResult({ ...simple, goal: "読む。書く。" }))
    .mockResolvedValueOnce(modelResult({ ...simple, nodes: [action("a", "調べる")] }));
  const { score } = await sentRequest(item, false, "invalid", () => ({ exchange, pending: () => undefined }));
  expect(exchange).toHaveBeenCalledTimes(2);
  expect(score).toEqual({ status: "generation_failed", percent: 0, violations: {
    initial: [{ code: "goal", path: "goal" }], repair: [{ code: "vague_action", path: "nodes.0.title" }],
  } });
});
