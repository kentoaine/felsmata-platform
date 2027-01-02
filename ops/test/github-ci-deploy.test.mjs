import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { runCiDeploy } from "../ci-deploy.mjs";
import { importEnvToVault, setupVault } from "../cli.mjs";
import { execute } from "../broker/process.mjs";
import { runBrokeredOperation } from "../broker/runner.mjs";
import { MemoryVault } from "../broker/vault.mjs";
import { validateOperation } from "../broker/policy.mjs";
import { defaultApiUrl } from "../deploy/cloudflare-deploy.mjs";
import { listGitHubSecrets, syncGitHubSecrets } from "../deploy/github-secrets.mjs";
import { githubEnvSecrets, loadCatalog } from "../secrets/catalog.mjs";

const root = resolve(import.meta.dirname, "../..");
const repo = "kentoaine/felsmata-platform", envName = "production";
const password = "dummy/? %test";
const values = {
  CLOUDFLARE_API_TOKEN: "synthetic/cloud-token",
  CLOUDFLARE_ACCOUNT_ID: "synthetic-account-id",
  SUPABASE_DB_URL: "postgresql://test:" + encodeURIComponent(password) + "@example.invalid/test",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_dummy"
};
const expected = Object.keys(values).sort();
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "fm-ci-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function approval() {
  const verdict = { decision: "APPROVE", reason: "synthetic", risk_level: "low", checks: [] };
  return Response.json({ choices: [{ message: { content: JSON.stringify(verdict) } }] });
}

test("GitHub 同期は指定4鍵だけを読み、1回の宛先審査後に stdin で送る", async t => {
  const vault = new MemoryVault({ ...values, OPENAI_API_KEY: "unrelated", SUPABASE_SERVICE_ROLE_KEY: "unused" });
  const reads = [], synced = [], reviews = [];
  const read = vault.get.bind(vault);
  vault.get = name => { reads.push(name); return read(name); };
  const result = await runBrokeredOperation({
    operation: "secrets:sync-github", repoRoot: root, auditDir: await temp(t), vault,
    fetchImpl: async (_, req) => {
      const dossier = JSON.parse(JSON.parse(req.body).messages[1].content);
      assert.equal(dossier.target, repo + " / " + envName);
      assert.deepEqual(dossier.secretNames.sort(), expected);
      for (const value of Object.values(values)) assert.ok(!req.body.includes(value));
      reviews.push(dossier.operation);
      return approval();
    },
    execImpl: async (command, args, opts) => {
      const name = args[2];
      assert.deepEqual(reviews, ["secrets:sync-github"]);
      assert.equal(command, "gh");
      assert.deepEqual(args, ["secret", "set", name, "--env", "production", "--repo", repo]);
      assert.deepEqual(opts, { input: values[name] });
      synced.push(name);
    }
  });
  assert.deepEqual(reads.sort(), expected);
  assert.deepEqual(synced.sort(), expected);
  assert.deepEqual(result.synced.sort(), expected);
  assert.throws(() => validateOperation("secrets:sync-github", { allowPartial: true }));
});

test("同期前に全件と宛先を検査し、status では gh の失敗を値なしで報告する", async t => {
  for (const secrets of [{ ...values, SUPABASE_DB_URL: undefined }, { ...values, SUPABASE_DB_URL: "invalid" }]) {
    await assert.rejects(syncGitHubSecrets({ repo, envName, secrets, execImpl: assert.fail }), /SUPABASE_DB_URL/);
  }
  await assert.rejects(listGitHubSecrets({ repo: "bad repo", execImpl: assert.fail }), /不正/);
  await assert.rejects(listGitHubSecrets({ envName: "a/b", execImpl: assert.fail }), /不正/);
  const names = ["CLOUDFLARE_API_TOKEN"];
  for (const available of [true, false]) {
    const result = await runBrokeredOperation({ operation: "secrets:status", repoRoot: root, auditDir: await temp(t),
      vault: new MemoryVault(values), fetchImpl: approval, execImpl: async (cmd, args) => {
        if (cmd === "npx") return { stdout: "[]" };
        assert.deepEqual([cmd, ...args], ["gh", "secret", "list", "--env", envName, "--repo", repo, "--json", "name"]);
        if (!available) throw new Error("sensitive diagnostic");
        return { stdout: JSON.stringify(names.map(name => ({ name }))) };
      }
    });
    assert.deepEqual(result.remote, []);
    assert.deepEqual(result.remoteMissing, ["SUPABASE_PUBLISHABLE_KEY"]);
    assert.deepEqual(result.githubRemote, available ? names : null);
    assert.deepEqual(result.githubRemoteMissing?.sort() ?? null, available ? expected.filter(name => !names.includes(name)) : null);
    if (!available) assert.ok(result.githubStatus && !result.githubStatus.includes("sensitive diagnostic"));
  }
});

const migration = "backend/supabase/migrations/20261214000000_demo.sql";
async function fixture(t) {
  const dir = await temp(t);
  for (const file of ["backend/api/src/env.ts", "backend/api/wrangler.toml", "apps/butchingu/web/.env.example"]) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await copyFile(join(root, file), join(dir, file));
  }
  await mkdir(dirname(join(dir, migration)), { recursive: true });
  await writeFile(join(dir, migration), "select 1;");
  await execute("git", ["init", "-q"], { cwd: dir });
  await execute("git", ["add", "--force", "."], { cwd: dir });
  return dir;
}

for (const [target, stagesExpected] of Object.entries({
  all: ["plan", "plan", "apply", "api", "web"],
  db: ["plan", "plan", "apply"],
  api: ["api"],
  web: ["web"]
})) test("CI は4鍵を回収・マスクし、対象に含まれる処理だけを順番に実行する " + target, async t => {
  const repoRoot = await fixture(t);
  const env = { ...values, GITHUB_SHA: "a".repeat(40) };
  const masks = [], logs = [], stages = [];
  const api = "https://synthetic-api.example.workers.dev";
  const result = await runCiDeploy({ env, repoRoot, target, writeMask: line => {
    assert.deepEqual(Object.keys(env), ["GITHUB_SHA"]);
    masks.push(line);
  }, log: line => logs.push(line), execImpl: async (cmd, args, opts) => {
    if (cmd === "psql") {
      assert.deepEqual(opts.env.PGPASSWORD, password);
      if (args.includes("-c")) {
        const sql = await readFile(args[args.lastIndexOf("-f") + 1], "utf8");
        assert.ok(sql.includes(env.GITHUB_SHA));
        stages.push("apply");
      } else stages.push("plan");
    } else if (cmd === "npx" && args.at(-1) === "deploy") {
      const isApi = opts.cwd === join(repoRoot, "backend/api");
      stages.push(isApi ? "api" : "web");
      return { stdout: (isApi ? api : "https://synthetic-web.example.workers.dev") + "\nCurrent Version ID: 00000000-0000-4000-8000-000000000001" };
    } else if (cmd === "npx" && args.includes("deployments")) return { stdout: "[]" };
    else if (cmd === "npm" && args.includes("build")) {
      const apiBaseUrl = target === "web" ? defaultApiUrl : api;
      assert.equal(opts.env.VITE_API_BASE_URL, apiBaseUrl);
      assert.equal(opts.env.VITE_SUPABASE_ANON_KEY, values.SUPABASE_PUBLISHABLE_KEY);
      await mkdir(join(opts.cwd, "dist"));
      await writeFile(join(opts.cwd, "dist/_headers"), "connect-src " + apiBaseUrl + ";");
    } else assert.ok(["npm", "npx"].includes(cmd));
    return { stdout: "" };
  }, fetchImpl: async url => {
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/v1/calls") return Response.json({ error: "missing_token" }, { status: 401 });
    return new Response("<html></html>", { headers: { "Content-Type": "text/html", "Content-Security-Policy": "default-src 'self'" } });
  } });
  assert.deepEqual(stages, stagesExpected);
  if (stages.includes("apply")) assert.deepEqual(result.db.applied, ["20261214000000"]);
  for (const value of [...Object.values(values), password, encodeURIComponent(password)]) {
    for (const variant of [value, encodeURIComponent(value)]) {
      assert.ok(masks.includes("::add-mask::" + variant.replaceAll("%", "%25")));
      assert.ok(!logs.join("").includes(variant));
    }
  }
});

test("CI は不正な対象・カタログ差分・漏洩・保護 SQL で後続を停止し、例外もマスクする", async t => {
  const repoRoot = await fixture(t);
  const options = { repoRoot, writeMask() {}, log: assert.fail, execImpl: assert.fail, fetchImpl: assert.fail };
  const run = override => runCiDeploy({ ...options, env: { ...values }, ...override });
  await assert.rejects(run({ target: "DB" }), /target/);
  const dir = join(repoRoot, "apps/butchingu/web");
  await writeFile(join(dir, ".env"), "synthetic=1");
  await execute("git", ["add", "-f", "."], { cwd: dir });
  const sample = join(dir, ".env.example");
  const original = await readFile(sample);
  await writeFile(sample, "");
  await assert.rejects(run({}), /カタログ/);
  await writeFile(sample, original);
  await assert.rejects(run({}), /env-file/);
  await execute("git", ["rm", "--cached", "--", ".env"], { cwd: dir });
  await writeFile(join(repoRoot, migration), "truncate table demo;");
  let calls = 0;
  await assert.rejects(run({ execImpl: async cmd => { calls++; assert.equal(cmd, "psql"); return { stdout: "" }; } }), /保護対象/);
  assert.equal(calls, 1);
  const variants = [...Object.values(values), password, encodeURIComponent(password), encodeURIComponent(values.SUPABASE_DB_URL)];
  await assert.rejects(run({ execImpl: async () => { throw new Error(variants.join("|")); } }),
    error => error.message === variants.map(() => "[REDACTED]").join("|"));
});

test("vault setup は既存の値を保ち、任意スキップ・新規生成・PEM 読込・再入力を処理する", async () => {
  const pending = ["SUPABASE_PUBLISHABLE_KEY", "APNS_PRIVATE_KEY", "OAUTH_CODE_HMAC_KEY", "SLACK_TOKEN_KEY"];
  const vault = new MemoryVault(Object.fromEntries(loadCatalog().filter(s => !pending.includes(s.name)).map(s => [s.name, "existing"])));
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" });
  const answers = ["", "synthetic-public", "/dummy/file.p8", "g", "s"];
  const { saved } = await setupVault({ vault, ask: async (message, hidden) => {
    if (message.includes("SUPABASE_PUBLISHABLE_KEY")) assert.equal(hidden, true);
    return answers.shift();
  }, tell() {}, readPem: async path => { assert.equal(path, "/dummy/file.p8"); return pem; } });
  assert.deepEqual(saved, pending.slice(0, 3));
  assert.equal(await vault.get("OPENAI_API_KEY"), "existing");
  assert.equal(await vault.get("APNS_PRIVATE_KEY"), pem);
  assert.ok((await vault.get("OAUTH_CODE_HMAC_KEY")).length >= 32);
  assert.equal(await vault.has("SLACK_TOKEN_KEY"), false);
  assert.equal(answers.length, 0);
});

test("vault import-env は既知鍵だけを検証して取り込み、既存を保護し未知鍵を除外する", async () => {
  const vault = new MemoryVault({ OPENAI_API_KEY: "existing-openai" });
  const envFile = [
    "# comment",
    "OPENAI_API_KEY=new-openai",
    "export GEMINI_API_KEY='dummy-gemini'",
    'ANTHROPIC_API_KEY="dummy-anthropic"',
    "SARASHINA_API_KEY=dummy-sarashina",
    "TYPESAFE_API_KEY=dummy-jev",
    "VITE_SUPABASE_URL=https://example.invalid",
    "UNRELATED_KEY=ignored"
  ].join("\n");
  const first = await importEnvToVault({ filePath: "/dummy/.env", vault, readEnv: async () => envFile });
  assert.deepEqual(first.saved, ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "SARASHINA_API_KEY", "TYPESAFE_API_KEY"]);
  assert.deepEqual(first.skippedExisting, ["OPENAI_API_KEY"]);
  assert.deepEqual(first.ignoredUnknown, ["VITE_SUPABASE_URL", "UNRELATED_KEY"]);
  assert.equal(await vault.get("OPENAI_API_KEY"), "existing-openai");
  assert.equal(await vault.get("SARASHINA_API_KEY"), "dummy-sarashina");
  const second = await importEnvToVault({ filePath: "/dummy/.env", vault, overwrite: true, readEnv: async () => "OPENAI_API_KEY=rotated-openai\n" });
  assert.deepEqual(second.saved, ["OPENAI_API_KEY"]);
  assert.equal(await vault.get("OPENAI_API_KEY"), "rotated-openai");
});

test("Actions の権限・固定 SHA・本番ゲート・ステップ限定の4鍵を検査する", async () => {
  const workflows = join(root, ".github/workflows");
  const deploy = await readFile(join(workflows, "deploy-backend.yml"), "utf8");
  const checks = await readFile(join(workflows, "ops-check.yml"), "utf8");
  for (const yaml of [checks, deploy]) {
    const actions = [...yaml.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map(m => m[1]);
    assert.ok(actions.length >= 2 && actions.every(a => /^[\w/-]+@[0-9a-f]{40}$/.test(a)));
    assert.equal((yaml.match(/persist-credentials: false/g) || []).length, actions.filter(a => a.startsWith("actions/checkout@")).length);
    assert.deepEqual(yaml.match(/^\s*permissions:.*(?:\n +[^\n]+)*/gm)?.map(s => s.trim()), ["permissions:\n  contents: read"]);
    assert.doesNotMatch(yaml, /write-all|:\s*write\b/);
  }
  assert.doesNotMatch(checks, /secrets\./);
  assert.doesNotMatch(deploy, /pull_request/);
  const [verify, production] = deploy.split("\n  deploy:\n");
  assert.doesNotMatch(verify, /secrets\.|environment:/);
  const main = "github.repository == 'kentoaine/felsmata-platform' && github.ref == 'refs/heads/main'";
  assert.match(verify, /^  push:\n    branches: \[main\]/m);
  const target = verify.split("  workflow_dispatch:\n    inputs:\n      target:\n")[1].split("\n\n")[0];
  assert.match(target, /type: choice/);
  assert.match(target, /options: \[選択してください, db, api, web, all\]/);
  assert.match(target, /required: true/);
  assert.doesNotMatch(target, /default:/);
  assert.equal(verify.match(/^    if: (.+)$/m)?.[1], main);
  const gate = production.match(/^    if: >-\n((?:      .+\n)+)/m)?.[1].trim().replace(/\s+/g, " ");
  assert.equal(gate, `${main} && github.event_name == 'workflow_dispatch' && contains(fromJSON('["db","api","web","all"]'), inputs.target)`);
  assert.match(production, /needs: verify/);
  assert.match(production, /environment: production/);
  const [install, step] = production.split("      - name: Deploy\n");
  assert.doesNotMatch(install, /secrets\./);
  const bindings = [...step.matchAll(/^          (\w+): \$\{\{ secrets\.(\w+) \}\}$/gm)];
  assert.ok(bindings.every(([, name, ref]) => name === ref));
  assert.deepEqual(bindings.map(m => m[1]).sort(), expected);
  assert.deepEqual(githubEnvSecrets().sort(), expected);
  assert.equal((deploy.match(/secrets\./g) || []).length, expected.length);
  assert.match(step, /^          DEPLOY_TARGET: \$\{\{ inputs\.target \}\}$/m);
  assert.doesNotMatch(deploy, /inputs\.target \|\| 'all'/);
  assert.match(step, /run: node ops\/ci-deploy\.mjs --target "\$DEPLOY_TARGET"/);
});
