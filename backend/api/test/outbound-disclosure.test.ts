import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");
const src = join(import.meta.dirname, "..", "src");
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter(path => path.endsWith(".ts"))
  .map(path => ({ path: relative(src, join(src, path)), code: readFileSync(join(src, path), "utf8") }));
const filesWith = (word: string) => sources.filter(file => file.code.includes(word)).map(file => file.path).sort();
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
    "api.anthropic.com": ["call-brain-provider.ts", "openai.ts"],
    "api.elevenlabs.io": ["introduction-speech.ts", join("routes", "calls.ts"), "voice-cleanup.ts"],
    "api.line.me": ["line.ts"],
    "api.notion.com": ["notion.ts"],
    "api.openai.com": ["call-brain-provider.ts", "openai.ts"],
    "api.ouraring.com": [join("routes", "oura.ts")],
    "api.sarashina.ai": ["sarashina.ts"],
    "api.typesafe.ai": ["jev.ts"],
    "discord.com": ["discord.ts"],
    "line.me": ["line.ts"],
    "slack.com": ["slack.ts"],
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
    "ingestion.ts ingestion openai",
    "memory-proposals.ts life_context anthropic",
    "memory-ranking.ts task_memory_scores openai",
    join("routes", "calls.ts") + " call_outcome openai",
    join("routes", "capture.ts") + " capture_tasks openai",
    "task-decomposition.ts decompose_task_tree openai",
  ]);
  expect(filesWith("askStructured(")).toEqual(["checked-output.ts", "ingestion.ts", "memory-proposals.ts",
    "memory-ranking.ts", join("routes", "calls.ts"), join("routes", "capture.ts")]);
  expect(filesWith("askChecked(")).toEqual(["task-decomposition.ts"]);
  expect(filesWith('provider: "anthropic"')).toEqual(["memory-proposals.ts"]);
});

it("通話の頭脳が外部のモデルを呼ぶ入口は、共有鍵を確かめる受け口の1つだけにする", () => {
  expect(filesWith("streamChat(")).toEqual(["call-brain-provider.ts", "call-brain-turn.ts"]);
  expect(filesWith("answerTurn(")).toEqual(["call-brain-turn.ts", join("routes", "call-brain.ts")]);
  expect(filesWith("sharedSecret(")).toEqual(["call-brain.ts", join("routes", "call-brain.ts")]);
});

it("区分だけを渡す判定と埋め込みは、決まった場所からだけ呼ぶ", () => {
  expect(filesWith("askChoice(")).toEqual(["condition-notices.ts", "group-decline.ts", "memory-intake.ts", "muripo.ts", "ring-decision.ts"]);
  expect(filesWith("embed(")).toEqual(["memory-background.ts", "query-embeddings.ts", "sarashina.ts"]);
  const consent = read("apps", "butchingu", "web", "src", "MuripoConsent.tsx");
  expect(consent).toContain("TypeSafe");
  expect(consent).toContain("Sarashina");
});
