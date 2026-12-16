import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { deployApiWorker, deployWebWorker, syncWorkerSecrets } from "../deploy/cloudflare-deploy.mjs";
import { deployBackend } from "../deploy/pipeline.mjs";
import { loadCatalog, generateSecretValue } from "../secrets/catalog.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const apiDir = join(repoRoot, "backend/api");
const oldId = "00000000-0000-4000-8000-000000000001";
const newId = "00000000-0000-4000-8000-000000000002";
const cloudflareEnv = { CLOUDFLARE_API_TOKEN: "dummy-cloud", CLOUDFLARE_ACCOUNT_ID: "dummy-account" };

test("Worker の登録値だけを bulk の stdin で渡す。必須欠損では呼ばない", async () => {
  const required = loadCatalog().filter(s => s.required && s.target === "worker-secret");
  const secrets = { ...cloudflareEnv };
  for (const spec of required) secrets[spec.name] = spec.generatable ? generateSecretValue(spec) : "dummy-" + spec.name;
  secrets.APNS_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  let calls = 0;
  const options = { secrets, apiDir, cloudflareEnv, allowPartial: true, execImpl: async (cmd, args, opts) => {
    calls++;
    assert.equal(cmd, "npx");
    assert.deepEqual(args, ["wrangler", "secret", "bulk"]);
    assert.deepEqual(Object.keys(JSON.parse(opts.input)).sort(), required.map(s => s.name).sort());
    assert.equal(JSON.parse(opts.input).APNS_PRIVATE_KEY, secrets.APNS_PRIVATE_KEY);
  } };
  await syncWorkerSecrets(options);
  delete secrets.OPENAI_API_KEY;
  await assert.rejects(syncWorkerSecrets(options), /OPENAI_API_KEY/);
  assert.equal(calls, 1);
});

test("only は挙げた鍵だけを渡し、未登録や対象外の鍵名では呼ばない", async () => {
  const inputs = [];
  const options = { secrets: { ...cloudflareEnv, TYPESAFE_API_KEY: "dummy-typesafe", ANTHROPIC_API_KEY: "dummy-anthropic", OPENAI_API_KEY: "dummy-openai" },
    apiDir, cloudflareEnv, only: "TYPESAFE_API_KEY,ANTHROPIC_API_KEY", execImpl: async (_cmd, _args, opts) => { inputs.push(JSON.parse(opts.input)); } };
  assert.deepEqual(await syncWorkerSecrets(options), { synced: ["TYPESAFE_API_KEY", "ANTHROPIC_API_KEY"] });
  assert.deepEqual(inputs, [{ TYPESAFE_API_KEY: "dummy-typesafe", ANTHROPIC_API_KEY: "dummy-anthropic" }]);
  await assert.rejects(syncWorkerSecrets({ ...options, only: "NOTION_CLIENT_ID", allowPartial: true }), /NOTION_CLIENT_ID/);
  for (const only of ["CLOUDFLARE_API_TOKEN", "TYPESAFE_API_KEY,TYPESAFE_API_KEY", ""]) await assert.rejects(syncWorkerSecrets({ ...options, only }), /--only/);
  assert.equal(inputs.length, 1);
});

for (const web of [false, true]) for (const fail of [false, true]) {
  test((web ? "WEB" : "API") + (fail ? " はスモーク失敗から復旧する" : " を検査してデプロイする"), async t => {
    const dir = await mkdtemp(join(tmpdir(), "fm-web-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const apiBaseUrl = "https://api.example.invalid";
    const url = "https://demo.test.workers.dev";
    let active = oldId;
    const commands = [], smokes = [];
    const execImpl = async (cmd, args, opts) => {
      commands.push([cmd, ...args].join(" "));
      if (cmd === "npm" && args.includes("build")) {
        assert.equal(opts.env.VITE_API_BASE_URL, apiBaseUrl);
        assert.ok(!opts.env.CLOUDFLARE_API_TOKEN);
        await mkdir(join(dir, "dist"));
        await writeFile(join(dir, "dist/_headers"), "Content-Security-Policy: connect-src 'self' " + apiBaseUrl + ";");
      }
      if (args.includes("deployments")) return { stdout: JSON.stringify([{ created_on: "2026-01-01", versions: [{ version_id: active, percentage: 100 }] }]) };
      if (args.includes("rollback")) active = args[2];
      if (args.at(-1) === "deploy") {
        active = newId;
        return { stdout: "  " + url + "\nCurrent Version ID: " + newId };
      }
      return { stdout: "" };
    };
    const fetchImpl = async (req, opts) => {
      const path = new URL(req).pathname;
      smokes.push([active, path]);
      if (active === newId && fail) return new Response("", { status: 500 });
      if (web) return new Response("<html></html>", { headers: { "Content-Type": "text/html", "Content-Security-Policy": "default-src 'self'" } });
      if (path === "/health") return Response.json({ ok: true });
      assert.equal(opts.method, "POST");
      return Response.json({ error: "missing_token" }, { status: 401 });
    };
    const options = { webDir: dir, apiDir, cloudflareEnv, fetchImpl, execImpl, publishableKey: "dummy-public", apiBaseUrl };
    const action = web ? deployWebWorker(options) : deployApiWorker(options);
    if (fail) {
      await assert.rejects(action, /復旧しました/);
      assert.ok(commands.includes("npx wrangler rollback " + oldId + " -y -m auto-rollback: smoke check failed"));
      assert.equal(smokes.at(-1)[0], oldId);
    } else {
      assert.equal((await action).versionId, newId);
      assert.ok(!commands.some(c => c.includes("rollback")));
    }
    assert.ok(commands.includes("npm run lint"));
    assert.ok(commands.includes("npm run typecheck"));
    assert.ok(commands.some(c => web ? c === "npm run build" : c.startsWith("npx wrangler deploy --dry-run --outdir")));
  });
}

test("パイプラインは適用 → API → WEB の順で、空差分・WEB 省略・途中失敗に対応", async () => {
  for (const [pending, withoutWeb, failAt, expected] of [
    [[1], false, null, ["db:migrate-plan", "db:migrate-apply", "worker:deploy-api", "worker:deploy-web"]],
    [[], true, null, ["db:migrate-plan", "worker:deploy-api"]],
    [[1], false, "db:migrate-apply", ["db:migrate-plan", "db:migrate-apply"]],
    [[], false, "worker:deploy-api", ["db:migrate-plan", "worker:deploy-api"]]
  ]) {
    const calls = [];
    const action = deployBackend({ repoRoot, withoutWeb, run: async op => {
      calls.push(op);
      if (op === failAt) throw new Error("failure");
      return { pending, url: "https://api.example.invalid" };
    } });
    if (failAt) await assert.rejects(action, /failure/);
    else await action;
    assert.deepEqual(calls, expected);
  }
});
