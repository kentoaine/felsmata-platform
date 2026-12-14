import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execute } from "./broker/process.mjs";
import { cloudKeys, inspectMigrationSql } from "./broker/policy.mjs";
import { createRedactor, maskFields, secretVariants } from "./broker/redact.mjs";
import { deployApiWorker, deployWebWorker } from "./deploy/cloudflare-deploy.mjs";
import { applyMigrations, planMigrations } from "./deploy/supabase-migrate.mjs";
import { getSecretSpec, githubEnvSecrets, validateSecretValue, verifyCatalogSync } from "./secrets/catalog.mjs";
import { scanTrackedFiles } from "./secrets/leak-scan.mjs";

function writeActionsMask(command) {
  if (process.env.GITHUB_ACTIONS !== "true") throw new Error("マスク登録には GitHub Actions が必要です。");
  process.stdout.write(command + "\n");
}

export async function runCiDeploy({
  env = process.env, target = "all", repoRoot = resolve(import.meta.dirname, ".."),
  execImpl = execute, fetchImpl = fetch, writeMask = writeActionsMask, log = console.log
} = {}) {
  const secrets = {};
  for (const name of githubEnvSecrets()) {
    secrets[name] = env[name];
    delete env[name];
  }
  const values = Object.values(secrets);
  const redact = createRedactor(values);
  try {
    for (const value of secretVariants(values)) {
      const escaped = value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
      writeMask("::add-mask::" + escaped);
    }
    if (!["all", "api", "db", "web"].includes(target)) throw new Error("target は all/db/api/web のいずれかです。");
    for (const [name, value] of Object.entries(secrets)) validateSecretValue(getSecretSpec(name), value);

    if (verifyCatalogSync(repoRoot).length) throw new Error("鍵カタログが一致しません。");
    const findings = await scanTrackedFiles(repoRoot);
    if (findings.length) throw new Error(JSON.stringify(findings));

    const result = {};
    if (target === "all" || target === "db") {
      const db = { dbUrl: secrets.SUPABASE_DB_URL, migrationsDir: join(repoRoot, "backend/supabase/migrations"), execImpl };
      const { pending } = await planMigrations(db);
      result.db = { applied: [] };
      if (pending.length) {
        inspectMigrationSql(pending);
        const appliedBy = env.GITHUB_SHA || (await execImpl("git", ["rev-parse", "--verify", "HEAD"], { cwd: repoRoot })).stdout.trim();
        result.db = await applyMigrations({ ...db, repoRoot, reviewedPending: pending, appliedBy, skipLocalTest: true });
      }
    }
    const apiDir = join(repoRoot, "backend/api");
    const cloudflareEnv = Object.fromEntries(cloudKeys.map(name => [name, secrets[name]]));
    const worker = { apiDir, cloudflareEnv, execImpl, fetchImpl };
    if (target === "all" || target === "api") result.api = await deployApiWorker(worker);
    if (target === "all" || target === "web") {
      result.web = await deployWebWorker({ ...worker, webDir: join(repoRoot, "apps/butchingu/web"),
        publishableKey: secrets.SUPABASE_PUBLISHABLE_KEY, apiBaseUrl: result.api?.url });
    }
    const safe = maskFields(result, redact);
    log(JSON.stringify(safe));
    return safe;
  } catch (error) {
    throw new Error(redact(error.message));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== "--target")) throw new Error("使い方: ci-deploy.mjs [--target all|db|api|web]");
    await runCiDeploy({ target: args[1] });
  } catch (error) {
    console.error(JSON.stringify(error.message));
    process.exitCode = 1;
  }
}
