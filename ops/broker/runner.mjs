import { join, resolve } from "node:path";
import { appendAudit } from "./audit.mjs";
import { createRedactor, maskFields } from "./redact.mjs";
import { reviewOperation } from "./llm-guard.mjs";
import { cloudKeys, inspectMigrationSql, requestedKeys, validateOperation } from "./policy.mjs";
import { KeychainVault } from "./vault.mjs";
import { execute } from "./process.mjs";
import { getSecretSpec, githubEnvSecrets, loadCatalog, validateSecretValue, workerVars } from "../secrets/catalog.mjs";
import { githubDestination, listGitHubSecrets, syncGitHubSecrets } from "../deploy/github-secrets.mjs";
import { applyMigrations, baselineMigrations, planMigrations } from "../deploy/supabase-migrate.mjs";
import { defaultApiUrl, deployApiWorker, deployWebWorker, syncWorkerSecrets, wrangler } from "../deploy/cloudflare-deploy.mjs";
import { deployBackend } from "../deploy/pipeline.mjs";

const targets = {
  "secrets:sync-worker": "felsmata-api",
  "worker:deploy-api": "felsmata-api",
  "worker:deploy-web": "butchingu-web",
  "agent:sync-elevenlabs": "ElevenLabs",
  "agent:sync-call-brain": "ElevenLabs"
};

const summaries = {
  "secrets:status": "Keychain の登録状態と Worker・GitHub Environment の鍵名を照合する",
  "secrets:sync-github": "GitHub Environment のデプロイ用4鍵を上書きする",
  "secrets:sync-worker": "登録した Worker 用の鍵を上書きする",
  "db:migrate-plan": "適用履歴を読み取り、未適用の SQL とチェックサムを照合する。読み取りのみで、SQL の適用はしない",
  "db:migrate-baseline": "指定版までを既適用として記録する",
  "db:migrate-apply": "ローカル DB テスト後に未適用の SQL を順に実行する",
  "worker:deploy-api": "検査と dry-run 後に API を更新し、health と未認証通話を検証する。失敗時は前版を復旧する",
  "worker:deploy-web": "公開設定でビルドし CSP を検証して WEB を更新する。失敗時は前版を復旧する",
  "agent:sync-elevenlabs": "設定済みエージェントの通話モデルと認証・記録の設定を同期する。withPrompt 指定時は、指示文、最初のひと言、動的変数の初期値、読み上げ（モデル・安定度・速さ）と応答の間の設定を上書きし、道具の note_item（client）と find_times、check_change、task_detail（webhook）を同期する。webhook の宛先は、このリポジトリの backend/api を配信している自前の Cloudflare Worker（felsmata-api）の /v1/call-tools で、通話ごとの印を動的変数からヘッダーに入れる。同名の道具は更新し、不足分は作成して接続する。古い check_slot と find_slots はエージェントから外すだけで、削除しない。声の ID は今の値を保つ",
  "agent:sync-call-brain": "ElevenLabs への書き込みは、plan の各行の request がすべて。request が null の行には書かない。plan に無い秘密・道具・エージェントには書かず、削除もしない。秘密の値は Keychain の CALL_BRAIN_SECRET。道具は、通話中の合意を受け取る client tool。エージェントの Custom LLM の宛先は brainUrl で、応答が無いときの予備は ElevenLabs が提供するモデル。brainUrl は、このリポジトリの backend/api を配信している自前の Cloudflare Worker（felsmata-api）の /v1。各書き込みの直前に ElevenLabs の一覧を読み直し、対象の状況が plan の id と違えば、その書き込みをせずに止まる。エージェントは書いたあと GET で読み返し、設定が違えば失敗で終わる。既存の通話エージェント（ELEVENLABS_AGENT_ID）は対象外。鍵の値は子プロセスの標準入力だけで渡す"
};
const brainPlanSummary = "ElevenLabs の秘密・道具・エージェントの一覧を読み取り、決まった名前に一致するものの ID を調べる。読み取りのみで、何も変更しない";
const brainKinds = ["秘密", "道具", "エージェント", "エージェント"];
const elevenId = /^[\w-]+$/;
const elevenWrite = /^(POST|PATCH) https:\/\/api\.elevenlabs\.io\/v1\/convai\/[\w/-]+$/;

function brainTargets(stdout) {
  let found;
  try { found = JSON.parse(stdout); } catch { found = null; }
  const targets = [found?.secret, found?.tool, ...(Array.isArray(found?.agents) ? found.agents : [])];
  const consistent = ({ id, request }) => request === null ? id !== null
    : elevenWrite.test(request) && (id === null ? request.startsWith("POST ") : request.startsWith("PATCH ") && request.endsWith("/" + id));
  if (targets.length !== 4 || targets[2]?.short !== false || targets[3]?.short !== true ||
      targets.some(item => typeof item?.name !== "string" || !(item.id === null || elevenId.test(item.id)) || !consistent(item)))
    throw new Error("ElevenLabs の登録状況を読み取れません。");
  return targets;
}

function backendScope(withoutWeb) {
  return { target: "fm_private / felsmata-api" + (withoutWeb ? "" : " / butchingu-web"),
    action: "DB 差分、API" + (withoutWeb ? "" : "、WEB") + " の順に、子の操作を1つずつ個別審査してから実行する。この操作自体は何も変更しない" };
}

export function runBrokeredOperation(config) {
  return run(config, {});
}

async function run(config, derived) {
  const { operation, options = {}, vault = new KeychainVault(), fetchImpl = fetch, execImpl = execute,
    auditDir, repoRoot = resolve(import.meta.dirname, "../..") } = config;
  const apiDir = join(repoRoot, "backend/api"), webDir = join(repoRoot, "apps/butchingu/web");
  const agentScript = (args, input, env) =>
    execImpl("python3", ["backend/agent/create_agent.py", "--key-from-stdin", ...args], { cwd: repoRoot, input, env });
  const event = { operation: "unknown", gitSha: null, requestedSecrets: [], policy: "DENY", llm: "未審査", exitCode: 1 };
  const values = {};
  let redact = createRedactor();
  async function review(dossier) {
    const decision = await reviewOperation(maskFields(dossier, redact), { fetchImpl });
    event.llm = decision.decision;
    event.reason = redact(decision.reason);
    if (!decision.approved) throw new Error(event.reason);
  }
  try {
    validateOperation(operation, options);
    event.operation = operation;
    event.gitSha = (await execute("git", ["rev-parse", "--verify", "HEAD"], { cwd: repoRoot })).stdout.trim();
    event.requestedSecrets = await requestedKeys(operation, options, vault);
    for (const name of event.requestedSecrets) {
      values[name] = await vault.get(name);
      redact = createRedactor(Object.values(values));
      validateSecretValue(getSecretSpec(name), values[name]);
    }
    const cloudflareEnv = Object.fromEntries(cloudKeys.filter(key => values[key]).map(key => [key, values[key]]));
    const vars = workerVars(apiDir);
    const db = { dbUrl: values.SUPABASE_DB_URL, migrationsDir: join(repoRoot, "backend/supabase/migrations"), appliedBy: event.gitSha, repoRoot };
    const backend = operation === "deploy:backend" ? backendScope(options.withoutWeb) : null;
    let target = backend?.target ?? targets[operation], github;
    if (operation.startsWith("db:")) target = new URL(db.dbUrl).hostname;
    if (operation === "secrets:sync-github" || operation === "secrets:status") {
      github = githubDestination();
      target = github.repo + " / " + github.envName;
      if (operation === "secrets:status") target = "Keychain / felsmata-api / " + target;
    }
    const dossier = { operation, target, gitSha: event.gitSha, secretNames: event.requestedSecrets,
      summary: { action: backend?.action ?? summaries[operation], ...options } };
    let plan;
    if (operation === "db:migrate-apply" || operation === "db:migrate-baseline") {
      // 履歴を読む許可と、その差分を書き込む許可を個別に取得する。
      await review({ ...dossier, operation: "db:migrate-plan", summary: { action: summaries["db:migrate-plan"] } });
      plan = await planMigrations(db);
      db.reviewedPending = plan.pending.filter(f => !options.through || f.version <= options.through);
      inspectMigrationSql(db.reviewedPending);
      dossier.pending = operation === "db:migrate-baseline"
        ? db.reviewedPending.map(({ version, filename, sha256 }) => ({ version, filename, sha256 }))
        : db.reviewedPending.map(({ filename, sql }) => ({ filename, sql }));
    }
    if (operation === "agent:sync-elevenlabs") {
      dossier.target = vars.ELEVENLABS_AGENT_ID;
      if (!/^[\w-]+$/.test(dossier.target ?? "") || !dossier.target) throw new Error("エージェント ID が不正です。");
    }
    let brain;
    if (operation === "agent:sync-call-brain") {
      await review({ ...dossier, secretNames: ["ELEVENLABS_API_KEY"], summary: { action: brainPlanSummary } });
      brain = brainTargets((await agentScript(["--brain-plan"], values.ELEVENLABS_API_KEY + "\n")).stdout);
      dossier.summary.brainUrl = defaultApiUrl + "/v1";
      dossier.plan = brain.map(({ name, id, request }, index) =>
        ({ kind: brainKinds[index], name, id, action: request === null ? "書かない" : id ? "上書き" : "新規作成", request }));
    }
    if (operation === "worker:deploy-web") dossier.summary.apiBaseUrl = derived.apiBaseUrl || defaultApiUrl;
    event.policy = "ALLOW";
    await review(dossier);
    await appendAudit({ ...event, phase: "approved", exitCode: null }, redact, auditDir);

    const deploy = { apiDir, webDir, cloudflareEnv, execImpl, fetchImpl };
    let result;
    switch (operation) {
      case "deploy:backend":
        result = await deployBackend({ repoRoot, withoutWeb: options.withoutWeb, run: (child, context = {}) => run({ ...config, operation: child, options: {}, vault }, context) });
        break;
      case "secrets:status": {
        const specs = loadCatalog().filter(s => s.target !== "web-build-var");
        const local = await vault.status(specs.map(s => s.name));
        let remote = null;
        if (event.requestedSecrets.length) {
          const { stdout } = await wrangler(apiDir, cloudflareEnv, execImpl, ["secret", "list"]);
          remote = JSON.parse(stdout).map(item => item.name);
        }
        const remoteMissing = remote && specs.filter(spec => spec.target === "worker-secret" &&
          local.some(item => item.name === spec.name && item.present) && !remote.includes(spec.name)).map(spec => spec.name);
        let githubRemote = null, githubStatus;
        try { githubRemote = await listGitHubSecrets({ ...github, execImpl }); }
        catch { githubStatus = "GitHub の鍵一覧を取得できません。gh の認証と Environment の権限を確認してください。"; }
        const githubRemoteMissing = githubRemote && githubEnvSecrets().filter(name => !githubRemote.includes(name));
        result = { local, remote, remoteMissing, githubRemote, githubRemoteMissing, githubStatus };
        break;
      }
      case "secrets:sync-github":
        result = await syncGitHubSecrets({ ...github, secrets: values, execImpl });
        break;
      case "secrets:sync-worker":
        result = await syncWorkerSecrets({ ...deploy, secrets: values, allowPartial: options.allowPartial, only: options.only });
        break;
      case "db:migrate-plan":
        result = await planMigrations(db);
        break;
      case "db:migrate-baseline":
        result = await baselineMigrations({ ...db, throughVersion: options.through });
        break;
      case "db:migrate-apply":
        result = await applyMigrations(db);
        break;
      case "worker:deploy-api":
        result = await deployApiWorker(deploy);
        break;
      case "worker:deploy-web":
        result = await deployWebWorker({ ...deploy, publishableKey: values.SUPABASE_PUBLISHABLE_KEY, apiBaseUrl: derived.apiBaseUrl });
        break;
      case "agent:sync-elevenlabs": {
        const args = ["backend/agent/create_agent.py", "--key-from-stdin", "--update", dossier.target];
        if (options.withPrompt) args.push("--with-prompt");
        await execImpl("python3", args, { cwd: repoRoot, input: values.ELEVENLABS_API_KEY + "\n" });
        result = { agentId: dossier.target };
        break;
      }
      case "agent:sync-call-brain": {
        const key = values.ELEVENLABS_API_KEY + "\n";
        const write = async (target, args, input, env) => {
          if (target.request === null) return target.id;
          const id = (await agentScript(args, input, env)).stdout.trim();
          if (!elevenId.test(id)) throw new Error("ElevenLabs の ID を読み取れません。");
          return id;
        };
        const update = ({ id }, ...extra) => id ? ["--update", id, ...extra] : [];
        const [secret, tool, long, short] = brain;
        const server = { FELSMATA_CALL_BRAIN_URL: dossier.summary.brainUrl,
          FELSMATA_CALL_BRAIN_SECRET_ID: await write(secret, ["--brain-secret", ...update(secret)], key + values.CALL_BRAIN_SECRET + "\n"),
          FELSMATA_CALL_BRAIN_TOOL_ID: await write(tool, ["--brain-tool"], key) };
        const agentId = await write(long, [...update(long, "--with-prompt"), "--custom-llm"], key, server);
        const shortAgentId = await write(short, [...update(short, "--with-prompt"), "--custom-llm", "--short-call"], key, server);
        result = { agentId, shortAgentId,
          configured: vars.ELEVENLABS_CALL_BRAIN_AGENT_ID === agentId && vars.ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID === shortAgentId };
        break;
      }
    }
    event.versionId = result.versionId;
    event.previousVersionId = result.previousVersionId;
    event.exitCode = 0;
    return maskFields(result, redact);
  } catch (error) {
    event.reason = redact(error.message);
    event.exitCode = error.exitCode || 1;
    event.versionId = error.versionId;
    event.previousVersionId = error.previousVersionId;
    throw new Error(event.reason);
  } finally {
    await appendAudit({ ...event, phase: "finished" }, redact, auditDir);
  }
}
