import { expect, it, vi } from "vitest";
import { z } from "zod";
import { corpus, embeddingCount, evaluateRanking, evaluationVectors, examples } from "./memory-evaluation";
import { taskEmbeddingText } from "../../src/memory/memory-ranking";

const content = (init: RequestInit): unknown => JSON.parse(z.string().parse(init.body));
const input = z.object({ input: z.string(), task_type: z.string() });
const chat = z.object({ messages: z.array(z.object({ content: z.string() })) });
const prompt = z.strictObject({
  task: z.strictObject({ title: z.string(), goal: z.string() }),
  memories: z.array(z.strictObject({ body: z.string(), context_kind: z.string() })).length(12),
});

function fakeEmbedding(_: string, init: RequestInit) {
  const request = input.parse(content(init));
  const vector = Array<number>(1536).fill(0);
  if (request.task_type === "RETRIEVAL_QUERY") {
    const index = examples.findIndex(example => taskEmbeddingText(example) === request.input);
    expect(index).toBeGreaterThanOrEqual(0);
    vector[index] = 1;
  } else {
    expect(request.task_type).toBe("RETRIEVAL_DOCUMENT");
    const id = corpus.findIndex(row => row.body === request.input);
    expect(id).toBeGreaterThanOrEqual(0);
    const index = Math.floor(id / 3);
    const direct = [0.6, 0.32, 0.8][id % 3] ?? 0;
    vector[index] = direct;
    vector[(index + 1) % examples.length] = 0.37;
    vector[examples.length + id] = Math.sqrt(1 - direct ** 2 - 0.37 ** 2);
  }
  return Promise.resolve(Response.json({ data: [{ embedding: vector }] }));
}

function fakeScores(_: string, init: RequestInit) {
  const user = chat.parse(content(init)).messages[1]?.content ?? "";
  const { task, memories } = prompt.parse(JSON.parse(user));
  const example = examples.find(item => item.title === task.title);
  const scores = memories.map(({ body }) => {
    if (example?.memories[0]?.body === body) return 95;
    if (example?.memories[1]?.body === body) return 80;
    return 0;
  });
  return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify({ scores }) } }] }));
}

it("架空の記憶30件とタスク10件で、類似順と候補12件の採点後の順位を比較する", async () => {
  expect(corpus).toHaveLength(30);
  expect(examples).toHaveLength(10);
  const embedding = vi.fn(fakeEmbedding);
  const scoring = vi.fn(fakeScores);
  const vectors = await evaluationVectors(embedding);
  const report = await evaluateRanking(vectors, scoring);
  expect(embedding).toHaveBeenCalledTimes(embeddingCount);
  expect(scoring).toHaveBeenCalledTimes(10);
  for (const [i, row] of report.rows.entries()) {
    expect(row.similarity.top5.slice(0, 2)).toEqual([3 * i + 3, 3 * i + 1]);
    expect(row.reranked.top5).toEqual([3 * i + 1, 3 * i + 2]);
  }
  expect(report.similarity.recallAt5).toBe(0.5);
  expect(report.reranked.recallAt5).toBe(1);
  expect(report.reranked.ndcgAt5).toBeGreaterThan(report.similarity.ndcgAt5);
  expect(report.reranked.ndcgAt5).toBe(1);
});

it("全候補が0点のときは検索 RPC と同じく類似順に戻す", async () => {
  const vectors = await evaluationVectors(fakeEmbedding);
  const report = await evaluateRanking(vectors, () => {
    const content = JSON.stringify({ scores: Array<number>(12).fill(0) });
    return Promise.resolve(Response.json({ choices: [{ message: { content } }] }));
  });
  expect(report.reranked).toEqual(report.similarity);
  for (const row of report.rows) expect(row.reranked).toEqual(row.similarity);
});
