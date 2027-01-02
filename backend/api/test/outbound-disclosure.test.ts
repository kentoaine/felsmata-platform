import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { filesWith, sources } from "./source-files";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const settingsCopy = read("apps", "felsmata", "ios", "FELSMATA", "Settings", "SettingsCopy.swift");
const sentence = (key: string) => new RegExp(`static let ${key} = `, "u").test(settingsCopy);

it("外部の送り先は、説明文のある事業者と、本人や所有者が接続した連携先だけにする", () => {
  const hosts = new Map<string, Set<string>>();
  for (const file of sources) {
    for (const [, host = ""] of file.code.matchAll(/https:\/\/([a-zA-Z0-9.-]+)/gu)) {
      hosts.set(host, (hosts.get(host) ?? new Set()).add(file.path));
    }
  }
  expect(Object.fromEntries([...hosts].sort().map(([host, files]) => [host, [...files].sort()]))).toEqual({
    "api.anthropic.com": ["ai/openai.ts", "calls/brain/call-brain-provider.ts"],
    "api.elevenlabs.io": ["calls/voice-cleanup.ts", "mcp/introduction-speech.ts", "routes/calls.ts"],
    "api.line.me": ["connectors/line.ts"],
    "api.notion.com": ["connectors/notion.ts"],
    "api.openai.com": ["ai/openai.ts", "calls/brain/call-brain-provider.ts"],
    "api.ouraring.com": ["routes/oura.ts"],
    "api.sarashina.ai": ["ai/sarashina.ts"],
    "api.typesafe.ai": ["ai/jev.ts"],
    "discord.com": ["connectors/discord.ts"],
    "line.me": ["connectors/line.ts"],
    "slack.com": ["connectors/slack.ts"],
  });
  for (const key of ["elevenLabs", "openAI", "anthropic", "typeSafe", "sarashina"]) {
    expect(sentence(key), key).toBe(true);
    expect(settingsCopy).toMatch(new RegExp(`static var all: \\[String\\] \\{[^}]*\\b${key}\\b`, "u"));
  }
});

it("文章を作るモデルへの依頼は、名前と提供元の組を固定し、説明文の範囲を広げるときにここを直す", () => {
  const requests = sources.flatMap(file =>
    [...file.code.matchAll(/\bask(?:Structured|Checked)\([^]{0,160}?\bname: "(\w+)"/gu)].map(([call, name = ""]) =>
      `${file.path} ${name} ${call.includes('provider: "anthropic"') ? "anthropic" : "openai"}`));
  expect(requests.sort()).toEqual([
    "mcp/introduction-reading.ts introduction_items openai",
    "memory/ingestion.ts ingestion openai",
    "memory/memory-proposals.ts life_context anthropic",
    "memory/memory-ranking.ts task_memory_scores openai",
    "routes/call-review.ts call_outcome openai",
    "routes/capture.ts capture_tasks openai",
    "tasks/task-decomposition.ts decompose_task_tree openai",
  ]);
  expect(filesWith("askStructured(")).toEqual(["ai/checked-output.ts", "mcp/introduction-reading.ts",
    "memory/ingestion.ts", "memory/memory-proposals.ts",
    "memory/memory-ranking.ts", "routes/call-review.ts", "routes/capture.ts"]);
  expect(filesWith("askChecked(")).toEqual(["tasks/task-decomposition.ts"]);
  expect(filesWith('provider: "anthropic"')).toEqual(["memory/memory-proposals.ts"]);
});

it("通話の頭脳が外部のモデルを呼ぶ入口は、共有鍵を確かめる受け口の1つだけにする", () => {
  expect(filesWith("streamChat(")).toEqual(["calls/brain/call-brain-provider.ts", "calls/brain/call-brain-turn.ts"]);
  expect(filesWith("answerTurn(")).toEqual(["calls/brain/call-brain-turn.ts", "routes/call-brain.ts"]);
  expect(filesWith("sharedSecret(")).toEqual(["calls/brain/call-brain.ts", "routes/call-brain.ts"]);
});

it("区分だけを渡す判定と埋め込みは、決まった場所からだけ呼ぶ", () => {
  expect(filesWith("askChoice(")).toEqual([
    "calls/scheduling/ring-decision.ts", "groups/condition-notices.ts", "groups/muripo.ts", "memory/memory-intake.ts",
    "planning/day-typesafe.ts",
  ]);
  expect(filesWith("embed(")).toEqual(["ai/sarashina.ts", "memory/memory-background.ts", "memory/query-embeddings.ts"]);
  const consent = read("apps", "butchingu", "web", "src", "muripo", "MuripoConsent.tsx");
  expect(consent).toContain("TypeSafe");
  expect(consent).toContain("Sarashina");
});
