import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPrivateKey, randomBytes } from "node:crypto";

export function loadCatalog() {
  return JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
}

export function githubEnvSecrets() {
  return loadCatalog().filter(spec => spec.githubEnv === true).map(spec => spec.name);
}

export function getSecretSpec(name) {
  const spec = loadCatalog().find(item => item.name === name);
  if (!spec) throw new Error("未定義の鍵名です。");
  return spec;
}

export function validateSecretValue(spec, value) {
  const invalid = () => { throw new Error(spec.name + " の形式を確認してください。"); };
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) invalid();
  if (spec.format !== "pem" && /[\r\n]/.test(value)) invalid();
  if (spec.minLength && value.trim().length < spec.minLength) invalid();
  if (spec.format === "pem") {
    try { createPrivateKey({ key: value, format: "pem" }); } catch { invalid(); }
  }
  if (spec.format === "base64-32") {
    const bytes = Buffer.from(value, "base64");
    if (bytes.length !== 32 || bytes.toString("base64") !== value) invalid();
  }
  if (["postgres-url", "https-url"].includes(spec.format)) {
    const url = URL.parse(value);
    if (!url || !(spec.format === "postgres-url" ? ["postgres:", "postgresql:"] : ["https:"]).includes(url.protocol)) invalid();
  }
  if (["SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_ANON_KEY"].includes(spec.name)) {
    if (value.startsWith("sb_secret_")) invalid();
    if (value.startsWith("eyJ")) {
      let role;
      try { role = JSON.parse(Buffer.from(value.split(".")[1], "base64url")).role; } catch { invalid(); }
      if (role !== "anon") invalid();
    }
  }
  return value;
}

export function generateSecretValue(spec) {
  if (!spec.generatable) throw new Error("自動生成できない鍵です。");
  return randomBytes(32).toString(spec.format === "base64-32" ? "base64" : "base64url");
}

export function workerVars(apiDir) {
  const toml = readFileSync(join(apiDir, "wrangler.toml"), "utf8");
  const section = /^\[vars\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml)?.[1] ?? "";
  return Object.fromEntries([...section.matchAll(/^(\w+)\s*=\s*"([^"]*)"/gm)].map(([, key, value]) => [key, value]));
}

export function verifyCatalogSync(repoRoot) {
  const catalog = loadCatalog();
  const api = join(repoRoot, "backend/api");
  const source = readFileSync(join(api, "src/env.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const body = /interface Env\s*\{([^}]+)}/.exec(source)?.[1] ?? "";
  const vars = workerVars(api);
  const bindings = [...body.matchAll(/^\s*(\w+)\??:\s*([^;]+);/gm)]
    .filter(([, name, type]) => !Object.hasOwn(vars, name) && !/^(DurableObjectNamespace\b|RateLimit\b)/.test(type))
    .map(([, name]) => name);
  const example = readFileSync(join(repoRoot, "apps/butchingu/web/.env.example"), "utf8");
  const targets = { "worker-secret": bindings, "web-build-var": [...example.matchAll(/^(VITE_\w+)=/gm)].map(m => m[1]) };
  const differences = [];
  for (const [target, sourceNames] of Object.entries(targets)) {
    const names = catalog.filter(s => s.target === target).map(s => s.name);
    for (const name of new Set([...sourceNames, ...names])) {
      if (sourceNames.filter(n => n === name).length !== 1 || names.filter(n => n === name).length !== 1) differences.push(name);
    }
  }
  return differences;
}
