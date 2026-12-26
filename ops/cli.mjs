import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { KeychainVault } from "./broker/vault.mjs";
import { runBrokeredOperation } from "./broker/runner.mjs";
import { generateSecretValue, getSecretSpec, loadCatalog, validateSecretValue, verifyCatalogSync } from "./secrets/catalog.mjs";
import { scanTrackedFiles } from "./secrets/leak-scan.mjs";
import { inspectMigrationSql } from "./broker/policy.mjs";
import { readMigrations } from "./deploy/supabase-migrate.mjs";

const root = resolve(import.meta.dirname, "..");
const usage = `使い方: node ops/cli.mjs <コマンド>
  catalog check | secrets scan | migrations check
  vault setup | vault status | vault set <鍵名> | vault import-file <鍵名> <PEMパス> | vault import-env <ENVパス> [--overwrite] | vault generate <鍵名>
  run secrets:status | run secrets:sync-github | run secrets:sync-worker [--allow-partial] [--only <鍵名,鍵名>]
  run db:migrate-plan | run db:migrate-baseline --through <最終適用版> | run db:migrate-apply
  run worker:deploy-api | run worker:deploy-web | run deploy:backend [--without-web]
  run agent:sync-elevenlabs [--with-prompt] | run agent:sync-call-brain`;

async function prompt(message, hidden = false) {
  if (!process.stdin.isTTY) throw new Error("ターミナルから実行してください。");
  process.stderr.write(message + " ");
  const output = hidden ? new Writable({ write(_chunk, _encoding, done) { done(); } }) : process.stderr;
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const abort = new AbortController();
  rl.once("SIGINT", () => abort.abort());
  try { return await rl.question("", { signal: abort.signal }); }
  finally { rl.close(); if (hidden) process.stderr.write("\n"); }
}

export async function setupVault({ vault, ask = prompt, tell = console.error, readPem = path => readFile(path, "utf8") }) {
  const saved = [];
  for (const spec of loadCatalog().filter(item => item.target !== "web-build-var")) {
    if (await vault.has(spec.name)) continue;
    tell(spec.name + "（" + (spec.required ? "必須" : "任意・" + spec.feature) + "） " + spec.hint);
    const choices = ["m", ...(spec.generatable ? ["g"] : []), ...(spec.required ? [] : ["s"])];
    let choice = "m";
    if (choices.length > 1) {
      const labels = { m: "m 入力", g: "g 新規生成", s: "s スキップ" };
      do { choice = (await ask(choices.map(key => labels[key]).join(" / "))).trim(); }
      while (!choices.includes(choice));
    }
    if (choice === "s") continue;
    let value;
    for (;;) {
      if (choice === "g") value = generateSecretValue(spec);
      else if (spec.format === "pem") {
        const path = await ask(".p8 / PEM ファイルのパス");
        try { value = await readPem(path); }
        catch { tell("ファイルを読み取れません。パスを確認してください。"); continue; }
      } else value = await ask(spec.name + " を入力（非表示）", true);
      try { validateSecretValue(spec, value); break; }
      catch (error) { tell(error.message); }
    }
    await vault.set(spec.name, value, { overwrite: false });
    saved.push(spec.name);
  }
  return { saved };
}

export async function importEnvToVault({ filePath, vault, overwrite = false, readEnv = path => readFile(path, "utf8") }) {
  const byName = new Map(loadCatalog().filter(item => item.target !== "web-build-var").map(item => [item.name, item]));
  const parsed = new Map();
  const ignoredUnknown = [];
  for (const rawLine of (await readEnv(filePath)).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (!byName.has(name)) { ignoredUnknown.push(name); continue; }
    let value = rawValue.trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1).replaceAll("\\n", "\n");
    else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) value = value.slice(1, -1);
    parsed.set(name, validateSecretValue(byName.get(name), value));
  }
  const saved = [], skippedExisting = [];
  for (const [name, value] of parsed) {
    if (!overwrite && await vault.has(name)) { skippedExisting.push(name); continue; }
    await vault.set(name, value, { overwrite });
    saved.push(name);
  }
  return { saved, skippedExisting, ignoredUnknown };
}

function parseFlags(args) {
  const options = {};
  const flags = new Map([["--without-web", "withoutWeb"], ["--allow-partial", "allowPartial"], ["--with-prompt", "withPrompt"], ["--through", "through"], ["--only", "only"]]);
  for (let index = 0; index < args.length; index++) {
    const name = flags.get(args[index]);
    if (!name || Object.hasOwn(options, name)) throw new Error(usage);
    options[name] = name === "through" || name === "only" ? args[++index] : true;
  }
  return options;
}

async function main([group, action, ...args]) {
  if (group === "secrets" && action === "scan" && !args.length) {
    const findings = await scanTrackedFiles(root);
    if (findings.length) process.exitCode = 1;
    return findings;
  }
  if (group === "migrations" && action === "check" && !args.length) {
    const migrations = await readMigrations(resolve(root, "backend/supabase/migrations"));
    inspectMigrationSql(migrations);
    return { checked: migrations.length };
  }
  if (group === "catalog" && action === "check" && !args.length) {
    const diff = verifyCatalogSync(root);
    if (diff.length) throw new Error("カタログ差分: " + diff.join(", "));
    return { catalog: "一致" };
  }
  if (group === "run") return runBrokeredOperation({ operation: action, options: parseFlags(args), repoRoot: root });
  if (group !== "vault") throw new Error(usage);
  const vault = new KeychainVault();
  if (action === "setup" && !args.length) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("ターミナルから実行してください。");
    return setupVault({ vault });
  }
  if (action === "status" && !args.length) return vault.status(loadCatalog().filter(s => s.target !== "web-build-var").map(s => s.name));
  if (action === "import-env" && (args.length === 1 || (args.length === 2 && args[1] === "--overwrite"))) {
    return importEnvToVault({ filePath: args[0], vault, overwrite: args[1] === "--overwrite" });
  }
  if (!["set", "import-file", "generate"].includes(action) || args.length !== (action === "import-file" ? 2 : 1)) throw new Error(usage);
  const spec = getSecretSpec(args[0]);
  if (spec.target === "web-build-var") throw new Error("公開変数はビルド時に設定します。");
  let value;
  if (action === "generate") value = generateSecretValue(spec);
  else if (action === "import-file") {
    if (spec.format !== "pem") throw new Error("import-file は PEM 鍵専用です。");
    value = await readFile(args[1], "utf8");
  } else value = await prompt(spec.name + " を入力（非表示）", true);
  await vault.set(spec.name, validateSecretValue(spec, value));
  return { saved: spec.name };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(JSON.stringify(await main(process.argv.slice(2)), null, 2) + "\n");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
