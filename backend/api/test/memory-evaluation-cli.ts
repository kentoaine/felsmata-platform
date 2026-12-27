import { readFileSync } from "node:fs";
import { argv, stdout } from "node:process";
import { embeddingCount, evaluateRanking, evaluationVectors, examples } from "./memory/memory-evaluation";

const mode = argv.at(-1);
if (mode !== "embeddings" && mode !== "scores" && mode !== "report") throw new Error("embeddings / scores / report を指定してください");
const answers: unknown[] = mode === "embeddings" ? [] : readFileSync(0, "utf8").trim().split(/\r?\n/u).map(line => JSON.parse(line) as unknown);
const expected = mode === "embeddings" ? 0 : embeddingCount + (mode === "report" ? examples.length : 0);
if (answers.length !== expected) throw new Error("受け取った応答の件数が違います");

let index = 0;
function brokerRequest(url: string, init: RequestInit) {
  if (index < answers.length) return Promise.resolve(Response.json(answers[index++]));
  if (typeof init.body !== "string") throw new Error("評価の入力には JSON が必要です");
  const input: unknown = JSON.parse(init.body);
  const request = { url, method: "POST", headers: init.headers, json: input, purpose: "FELSMATA 架空の記憶とタスクの検索評価" };
  stdout.write(JSON.stringify(request) + "\n");
  const empty = mode === "embeddings"
    ? { data: [{ embedding: [1, ...Array<number>(1535).fill(0)] }] }
    : { choices: [{ message: { content: JSON.stringify({ scores: Array<number>(12).fill(0) }) } }] };
  return Promise.resolve(Response.json(empty));
}

const vectors = await evaluationVectors(brokerRequest);
if (mode !== "embeddings") {
  const result = await evaluateRanking(vectors, brokerRequest);
  if (mode === "report") stdout.write(JSON.stringify(result) + "\n");
}
