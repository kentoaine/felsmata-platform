import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { cases, pastTasks, removedActions, type EvalCase } from "./decomposition-eval-cases";
import { setup } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * 文脈なし・ありで OpenAI に送る本文を比べる。DECOMPOSITION_EVAL_DIR を指定すると、
 * Chat Completions にそのまま送れる JSON と差分の一覧をそのフォルダへ書き出す。
 */
const outDir = process.env.DECOMPOSITION_EVAL_DIR;
const deployedModel = /^OPENAI_MODEL = "(.+)"$/mu.exec(readFileSync(join(import.meta.dirname, "../wrangler.toml"), "utf8"))?.[1];
const request = z.object({
  model: z.string(),
  messages: z.tuple([
    z.object({ role: z.literal("system"), content: z.string() }), z.object({ role: z.literal("user"), content: z.string() }),
  ]),
  response_format: z.object({ type: z.literal("json_schema"), json_schema: z.object({ name: z.string(), strict: z.literal(true), schema: z.unknown() }) }),
});

async function sentRequest(item: EvalCase, withContext: boolean) {
  const categoryId = crypto.randomUUID();
  const state = setup({
    rows: structuredClone(pastTasks),
    env: { OPENAI_MODEL: process.env.OPENAI_MODEL ?? deployedModel ?? "" },
    context: withContext ? {
      related: item.related, categories: [{ name: item.category }], archived: removedActions,
      answers: item.answers,
    } : { consent: false },
  });
  const response = await state.post("/tasks", { ...item.task, categoryId });
  expect(response.status).toBe(201);
  const call = state.model.mock.calls.find(([url]) => url === "https://api.openai.com/v1/chat/completions");
  const raw = call?.[1].body;
  if (typeof raw !== "string") throw new Error("missing model call");
  return { body: request.parse(JSON.parse(raw)), raw: JSON.parse(raw) as unknown };
}

describe("分解の評価用の入力", () => {
  const summary: string[] = [];

  it.each(cases.map((item, index) => ({ ...item, index })))("$slug: 文脈は入力の context と指示文の追記だけを変える", async item => {
    const plain = await sentRequest(item, false);
    const personal = await sentRequest(item, true);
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
    const name = `${String(item.index + 1).padStart(2, "0")}-${item.slug}`;
    summary.push(`## ${name}: ${item.task.title}`, "", "文脈ありで足される入力（context）:", "", "```json",
      JSON.stringify(context, null, 2), "```", "");
    if (!outDir) return;
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${name}.without.json`), JSON.stringify(plain.raw, null, 2) + "\n");
    writeFileSync(join(outDir, `${name}.with.json`), JSON.stringify(personal.raw, null, 2) + "\n");
  });

  it("差分の一覧を書き出す", () => {
    expect(summary.length).toBeGreaterThan(0);
    if (!outDir) return;
    writeFileSync(join(outDir, "context-diff.md"), ["# 文脈なし・ありの入力の差", "", "架空のデータだけを使っている。", "", ...summary].join("\n"));
  });
});
