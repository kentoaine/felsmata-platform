import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog, validateSecretValue, workerVars } from "../secrets/catalog.mjs";
import { cloudKeys, workerSecretSpecs } from "../broker/policy.mjs";
import { execute } from "../broker/process.mjs";

export const defaultApiUrl = "https://felsmata-api.felsmata.workers.dev";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function wrangler(dir, cloudflareEnv, execImpl, args, input) {
  const env = { WRANGLER_WRITE_LOGS: "false", WRANGLER_SEND_METRICS: "false", npm_config_offline: "true" };
  for (const name of cloudKeys) if (cloudflareEnv[name]) env[name] = cloudflareEnv[name];
  return execImpl("npx", ["wrangler", ...args], { cwd: dir, env, input });
}

export async function syncWorkerSecrets({ apiDir, secrets, cloudflareEnv, allowPartial = false, only, execImpl = execute }) {
  const entries = {};
  for (const spec of workerSecretSpecs(only)) {
    if (!Object.hasOwn(secrets, spec.name)) {
      if (only || spec.required || !allowPartial) throw new Error(spec.name + " が未登録です。");
      continue;
    }
    entries[spec.name] = validateSecretValue(spec, secrets[spec.name]);
  }
  await wrangler(apiDir, cloudflareEnv, execImpl, ["secret", "bulk"], JSON.stringify(entries));
  return { synced: Object.keys(entries) };
}

async function currentVersion(run) {
  let stdout;
  try { ({ stdout } = await run(["deployments", "list", "--json"])); }
  catch (error) {
    if (/\[code:\s*10007\]/i.test(error.message)) return null;
    throw error;
  }
  const deployments = JSON.parse(stdout);
  if (!Array.isArray(deployments)) throw new Error("デプロイ履歴が不正です。");
  if (!deployments.length) return null;
  const latest = deployments.sort((a, b) => b.created_on.localeCompare(a.created_on))[0];
  if (latest.versions.length !== 1 || latest.versions[0].percentage !== 100 || !uuid.test(latest.versions[0].version_id))
    throw new Error("現行バージョンを一意に特定できません。");
  return latest.versions[0].version_id;
}

async function release({ run, fallbackUrl, smoke }) {
  const previousVersionId = await currentVersion(run);
  const { stdout } = await run(["deploy"]);
  const versionId = /Current Version ID:\s*([\w-]+)/i.exec(stdout)?.[1];
  const publishedUrl = /^\s*(https:\/\/[\w.-]+\.workers\.dev)\/?\s*$/m.exec(stdout)?.[1];
  const url = fallbackUrl || publishedUrl;
  try {
    if (!uuid.test(versionId ?? "") || !url) throw new Error("デプロイ結果の版または URL が取得できません。");
    await smoke(url);
    return { previousVersionId, versionId, url };
  } catch (cause) {
    const versions = { versionId, previousVersionId };
    if (!previousVersionId) throw Object.assign(new Error("初回デプロイの確認失敗: " + cause.message), versions);
    if (await currentVersion(run) !== versionId) throw Object.assign(new Error("現行版を確認できず復旧を停止しました。"), versions);
    await run(["rollback", previousVersionId, "-y", "-m", "auto-rollback: smoke check failed"]);
    if (await currentVersion(run) !== previousVersionId) throw Object.assign(new Error("復旧版が現行になっていません。"), versions);
    try { await smoke(url); }
    catch { throw Object.assign(new Error("ロールバック後のスモーク確認に失敗しました。"), versions); }
    throw Object.assign(new Error("スモーク確認失敗。前の版に復旧しました。"), versions);
  }
}

function request(fetchImpl, url, method = "GET") {
  return fetchImpl(url, { method, redirect: "error", signal: AbortSignal.timeout(15000) });
}

export async function deployApiWorker({ apiDir, cloudflareEnv, fetchImpl = fetch, execImpl = execute, skipChecks = false, apiBaseUrl }) {
  if (!skipChecks) {
    for (const args of [["run", "typecheck"], ["run", "lint"], ["test"]]) await execImpl("npm", args, { cwd: apiDir });
    const out = await mkdtemp(join(tmpdir(), "fm-worker-"));
    try { await wrangler(apiDir, {}, execImpl, ["deploy", "--dry-run", "--outdir", out]); }
    finally { await rm(out, { recursive: true, force: true }); }
  }
  return release({
    run: args => wrangler(apiDir, cloudflareEnv, execImpl, args), fallbackUrl: apiBaseUrl,
    smoke: async url => {
      const health = await request(fetchImpl, new URL("/health", url));
      if (health.status !== 200 || (await health.json()).ok !== true) throw new Error("health 応答が不正です。");
      const calls = await request(fetchImpl, new URL("/v1/calls", url), "POST");
      if (calls.status !== 401 || (await calls.json()).error !== "missing_token") throw new Error("未認証通話の応答が不正です。");
    }
  });
}

export async function deployWebWorker({ webDir, apiDir, cloudflareEnv, publishableKey, apiBaseUrl = defaultApiUrl, webBaseUrl, fetchImpl = fetch, execImpl = execute, skipChecks = false }) {
  const env = { VITE_SUPABASE_URL: workerVars(apiDir).SUPABASE_URL, VITE_SUPABASE_ANON_KEY: publishableKey, VITE_API_BASE_URL: apiBaseUrl };
  for (const spec of loadCatalog().filter(s => s.target === "web-build-var")) validateSecretValue(spec, env[spec.name]);
  if (!skipChecks) for (const task of ["lint", "typecheck", "test"]) await execImpl("npm", ["run", task], { cwd: webDir });
  await execImpl("npm", ["run", "build"], { cwd: webDir, env });
  const headers = await readFile(join(webDir, "dist/_headers"), "utf8");
  const connect = /\bconnect-src\s+([^;\n]+)/i.exec(headers)?.[1].split(/\s+/) ?? [];
  if (headers.includes("__SUPABASE_ORIGIN__") || !connect.includes(new URL(apiBaseUrl).origin)) throw new Error("ビルド後の接続先 CSP を確認してください。");
  return release({
    run: args => wrangler(webDir, cloudflareEnv, execImpl, args), fallbackUrl: webBaseUrl,
    smoke: async url => {
      const res = await request(fetchImpl, new URL("/", url));
      const csp = res.headers.get("content-security-policy");
      if (res.status !== 200 || !/^text\/html\b/i.test(res.headers.get("content-type") || "") || !csp || csp.includes("__SUPABASE_ORIGIN__") ||
          !/<html(?:\s|>)/i.test(await res.text()))
        throw new Error("WEB の HTML または CSP が不正です。");
    }
  });
}
