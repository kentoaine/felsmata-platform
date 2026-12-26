import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { KeychainVault, MemoryVault } from "../broker/vault.mjs";
import { createRedactor } from "../broker/redact.mjs";
import { appendAudit } from "../broker/audit.mjs";
import { inspectMigrationSql, validateOperation } from "../broker/policy.mjs";
import { assertLoopbackUrl, reviewOperation } from "../broker/llm-guard.mjs";
import { runBrokeredOperation } from "../broker/runner.mjs";

const approved = { decision: "APPROVE", risk_level: "low", reason: "許可", checks: ["scope"] };
const reply = content => Response.json({ choices: [{ message: { content } }] });
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), "fm-ops-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("許可リスト・SQL ガードは LLM に依存しない", () => {
  assert.throws(() => validateOperation("shell", {}));
  assert.throws(() => validateOperation("worker:deploy-api", { command: "whoami" }));
  assert.throws(() => validateOperation("db:migrate-baseline", {}));
  for (const sql of ["select * from public.felsmata_test", 'update "bt_tasks" set x=1', "delete from supabase_migrations.test",
    "drop /* comment */ database demo", 'drop schema if exists "public"', "truncate table demo", "alter -- comment\n role anon login"]) {
    assert.throws(() => inspectMigrationSql([{ sql }]));
  }
  inspectMigrationSql([{ sql: "-- 旧 felsmata_* は説明だけ\nselect 1" }]);
  inspectMigrationSql([{ sql: "/* outer /* inner */ bt_old */ select 'legitimate\\path'" }]);
});

test("未知操作は Vault と審査を呼ばず、拒否だけを記録する", async t => {
  const dir = await temp(t);
  await assert.rejects(runBrokeredOperation({ operation: "not-allowed", auditDir: dir, vault: {},
    fetchImpl: () => assert.fail(), execImpl: () => assert.fail() }), /未許可/);
  const record = JSON.parse(await readFile(join(dir, "audit.jsonl"), "utf8"));
  assert.equal(record.policy, "DENY");
  assert.deepEqual(record.requestedSecrets, []);
});

test("loopback 限定・リダイレクト禁止・厳格 JSON・通信失敗時は拒否", async () => {
  for (const url of ["https://example.com/review", "file:///tmp/file", "http://localhost.example.com", "http://localhost@external.invalid"])
    assert.throws(() => assertLoopbackUrl(url));
  assert.doesNotThrow(() => assertLoopbackUrl("http://[::1]:8000/"));
  for (const fetchImpl of [
    async () => { throw new Error("offline"); }, async () => new Response("", { status: 500 }), async () => reply("{"),
    async () => reply(JSON.stringify({ ...approved, decision: "DENY" })), async () => reply('{"decision":"APPROVE"}'),
    async (_, options) => { assert.equal(options.redirect, "error"); assert.ok(options.signal); return reply(JSON.stringify({ ...approved, checks: 1 })); }
  ]) assert.equal((await reviewOperation({}, { fetchImpl })).approved, false);
});

test("審査は推論を切って既定のモデルへ送り、失敗の種類を理由に残す", async t => {
  const saved = process.env.FELSMATA_LLM_MODEL;
  t.after(() => { if (saved === undefined) delete process.env.FELSMATA_LLM_MODEL; else process.env.FELSMATA_LLM_MODEL = saved; });
  const models = [];
  const capture = async (_, options) => {
    const body = JSON.parse(options.body);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.deepEqual(body.response_format, { type: "json_object" });
    models.push(body.model);
    return reply(JSON.stringify(approved));
  };
  delete process.env.FELSMATA_LLM_MODEL;
  assert.equal((await reviewOperation({}, { fetchImpl: capture })).approved, true);
  process.env.FELSMATA_LLM_MODEL = "other-model";
  await reviewOperation({}, { fetchImpl: capture });
  assert.deepEqual(models, ["local-qwen", "other-model"]);

  const delayedReply = (_, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(reply(JSON.stringify(approved))), 1000);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
  for (const [fetchImpl, expected] of [
    [async () => { throw new TypeError("fetch failed"); }, /接続できません/],
    [async () => Response.json({ error: { code: "model_not_found" } }, { status: 404 }), /HTTP 404/],
    [async () => new Response("", { status: 503 }), /HTTP 503/],
    [async () => reply("{"), /応答の形が不正/],
    [async () => Response.json({ choices: [] }), /応答の形が不正/],
    [async () => reply(JSON.stringify({ ...approved, extra: 1 })), /応答の形が不正/],
    [delayedReply, /0\.02 秒で打ち切り/]
  ]) {
    const result = await reviewOperation({}, { fetchImpl, timeoutMs: 20 });
    assert.deepEqual([result.approved, result.decision], [false, "DENY"]);
    assert.match(result.reason, expected);
  }
  const denied = await reviewOperation({}, { fetchImpl: async () => reply(JSON.stringify({ ...approved, decision: "DENY", reason: "破壊的" })) });
  assert.deepEqual([denied.approved, denied.reason], [false, "破壊的"]);
});

test("一括反映の審査には実際に含む対象だけを渡す", async t => {
  const dir = await temp(t);
  for (const [options, target, action] of [
    [{ withoutWeb: true }, "fm_private / felsmata-api", /^DB 差分、API の順に.*何も変更しない$/],
    [{}, "fm_private / felsmata-api / butchingu-web", /^DB 差分、API、WEB の順に.*何も変更しない$/]
  ]) {
    let dossier;
    await assert.rejects(runBrokeredOperation({ operation: "deploy:backend", options, auditDir: dir, vault: new MemoryVault({}),
      execImpl: () => assert.fail(), fetchImpl: async (_, req) => {
        dossier = JSON.parse(JSON.parse(req.body).messages[1].content);
        return reply(JSON.stringify({ ...approved, decision: "DENY", reason: "審査で停止" }));
      } }), /審査で停止/);
    assert.equal(dossier.target, target);
    assert.match(dossier.summary.action, action);
    assert.equal(dossier.summary.withoutWeb, options.withoutWeb);
  }
});

test("通話モデルの更新を審査し、指示文の有無にかかわらず鍵は標準入力だけで渡す", async t => {
  const dir = await temp(t);
  const vault = new MemoryVault({ ELEVENLABS_API_KEY: "fixture" });
  for (const withPrompt of [false, true]) {
    let request, command;
    const result = await runBrokeredOperation({ operation: "agent:sync-elevenlabs", options: { withPrompt }, vault, auditDir: dir,
      fetchImpl: async (_, req) => {
        assert.ok(!req.body.includes("fixture"));
        request = JSON.parse(JSON.parse(req.body).messages[1].content);
        return reply(JSON.stringify(approved));
      },
      execImpl: async (cmd, args, opts) => {
        command = [cmd, ...args];
        assert.equal(opts.input, "fixture\n");
      },
    });
    assert.match(request.summary.action, /通話モデル/);
    assert.equal(request.summary.withPrompt, withPrompt);
    assert.equal(result.agentId, request.target);
    assert.deepEqual(command, ["python3", "backend/agent/create_agent.py", "--key-from-stdin", "--update", request.target,
      ...(withPrompt ? ["--with-prompt"] : [])]);
  }
});

test("通話の頭脳の登録は、読み取った書き込みの一覧を審査に示し、その書き込みだけを実行する", async t => {
  const dir = await temp(t);
  const shared = "s".repeat(32);
  const vault = new MemoryVault({ ELEVENLABS_API_KEY: "fixture", CALL_BRAIN_SECRET: shared });
  const script = ["python3", "backend/agent/create_agent.py", "--key-from-stdin"];
  const server = { FELSMATA_CALL_BRAIN_URL: "https://felsmata-api.felsmata.workers.dev/v1",
    FELSMATA_CALL_BRAIN_SECRET_ID: "reference", FELSMATA_CALL_BRAIN_TOOL_ID: "tool_0" };
  const api = "https://api.elevenlabs.io/v1/convai/";
  const fresh = { secret: { name: "entry", id: null, request: "POST " + api + "secrets" },
    tool: { name: "note_item", id: null, request: "POST " + api + "tools" },
    agents: [{ name: "通常", id: null, request: "POST " + api + "agents/create", short: false },
      { name: "短い通話", id: null, request: "POST " + api + "agents/create", short: true }] };
  const existing = { secret: { name: "entry", id: "reference", request: "PATCH " + api + "secrets/reference" },
    tool: { name: "note_item", id: "tool_0", request: null },
    agents: [{ name: "通常", id: "agent_0", request: "PATCH " + api + "agents/agent_0", short: false },
      { name: "短い通話", id: "agent_1", request: "PATCH " + api + "agents/agent_1", short: true }] };
  const attempt = async ({ plan, verdicts = [approved, approved], written = id => id }) => {
    const commands = [], reviews = [];
    const config = { operation: "agent:sync-call-brain", vault, auditDir: dir,
      fetchImpl: async (_, req) => {
        assert.ok(!req.body.includes("fixture") && !req.body.includes(shared));
        reviews.push(JSON.parse(JSON.parse(req.body).messages[1].content));
        return reply(JSON.stringify(verdicts[reviews.length - 1]));
      },
      execImpl: async (cmd, args, opts) => {
        commands.push([cmd, ...args, opts.input, opts.env]);
        if (args.includes("--brain-plan")) return { stdout: (typeof plan === "string" ? plan : JSON.stringify(plan)) + "\n" };
        assert.equal(reviews.length, 2);
        const id = args.includes("--brain-secret") ? "reference" : args.includes("--brain-tool") ? "tool_0"
          : args.includes("--short-call") ? "agent_1" : "agent_0";
        return { stdout: written(id) + "\n" };
      } };
    let result, failure;
    try { result = await runBrokeredOperation(config); } catch (error) { failure = error; }
    return { commands, reviews, result, failure };
  };
  const created = await attempt({ plan: fresh });
  assert.deepEqual(created.commands, [
    [...script, "--brain-plan", "fixture\n", undefined],
    [...script, "--brain-secret", "fixture\n" + shared + "\n", undefined],
    [...script, "--brain-tool", "fixture\n", undefined],
    [...script, "--custom-llm", "fixture\n", server],
    [...script, "--custom-llm", "--short-call", "fixture\n", server],
  ]);
  assert.deepEqual(created.reviews[1].plan, [
    { kind: "秘密", name: "entry", id: null, action: "新規作成", request: "POST " + api + "secrets" },
    { kind: "道具", name: "note_item", id: null, action: "新規作成", request: "POST " + api + "tools" },
    { kind: "エージェント", name: "通常", id: null, action: "新規作成", request: "POST " + api + "agents/create" },
    { kind: "エージェント", name: "短い通話", id: null, action: "新規作成", request: "POST " + api + "agents/create" },
  ]);
  const updated = await attempt({ plan: existing });
  assert.deepEqual(updated.commands, [
    [...script, "--brain-plan", "fixture\n", undefined],
    [...script, "--brain-secret", "--update", "reference", "fixture\n" + shared + "\n", undefined],
    [...script, "--update", "agent_0", "--with-prompt", "--custom-llm", "fixture\n", server],
    [...script, "--update", "agent_1", "--with-prompt", "--custom-llm", "--short-call", "fixture\n", server],
  ]);
  assert.deepEqual(updated.reviews[1].plan, [
    { kind: "秘密", name: "entry", id: "reference", action: "上書き", request: "PATCH " + api + "secrets/reference" },
    { kind: "道具", name: "note_item", id: "tool_0", action: "書かない", request: null },
    { kind: "エージェント", name: "通常", id: "agent_0", action: "上書き", request: "PATCH " + api + "agents/agent_0" },
    { kind: "エージェント", name: "短い通話", id: "agent_1", action: "上書き", request: "PATCH " + api + "agents/agent_1" },
  ]);
  for (const { reviews, result } of [created, updated]) {
    assert.match(reviews[0].summary.action, /読み取りのみ/);
    assert.deepEqual([reviews[0].secretNames, reviews[0].plan], [["ELEVENLABS_API_KEY"], undefined]);
    assert.deepEqual(reviews[1].secretNames, ["ELEVENLABS_API_KEY", "CALL_BRAIN_SECRET"]);
    assert.deepEqual([reviews[1].target, reviews[1].summary.brainUrl], ["ElevenLabs", server.FELSMATA_CALL_BRAIN_URL]);
    assert.deepEqual(result, { agentId: "agent_0", shortAgentId: "agent_1", configured: false });
  }
  const denied = { ...approved, decision: "DENY", reason: "審査で停止" };
  assert.deepEqual((await attempt({ plan: existing, verdicts: [denied] })).commands, []);
  assert.equal((await attempt({ plan: existing, verdicts: [approved, denied] })).commands.length, 1);
  const altered = change => { const plan = structuredClone(existing); change(plan); return plan; };
  for (const plan of ["", "[]", altered(p => { p.secret.id = "a b"; }), altered(p => { p.agents[1].short = false; }),
    altered(p => { delete p.tool; }), altered(p => { p.tool.id = null; }),
    altered(p => { p.secret.request = "POST https://example.invalid/v1/convai/secrets"; }),
    altered(p => { p.agents[0].request = "DELETE " + api + "agents/agent_0"; }),
    altered(p => { p.agents[0].request = "PATCH " + api + "agents/agent_9"; }),
    altered(p => { p.secret.request = "POST " + api + "secrets"; })]) {
    const { commands, reviews, failure } = await attempt({ plan });
    assert.match(failure.message, /登録状況/);
    assert.deepEqual([commands.length, reviews.length], [1, 1]);
  }
  const broken = await attempt({ plan: fresh, written: id => id === "agent_1" ? "失敗 " + shared : id });
  assert.ok(broken.failure && !broken.failure.message.includes(shared));
  assert.ok(!(await readFile(join(dir, "audit.jsonl"), "utf8")).includes(shared));
});

test("審査・実行・監査で鍵を分離し、子プロセスの失敗をマスクする", async t => {
  const dir = await temp(t);
  const values = { CLOUDFLARE_API_TOKEN: "dummy cf/token=?", CLOUDFLARE_ACCOUNT_ID: "dummy-account-id",
    SUPABASE_DB_URL: "postgres://dummy:dummy-pw@localhost/demo", OPENAI_API_KEY: "unrelated-model-key" };
  const vault = new MemoryVault(values);
  const reads = [];
  const read = vault.get.bind(vault);
  vault.get = name => { reads.push(name); return read(name); };
  const execCalls = [];
  const config = { operation: "worker:deploy-api", auditDir: dir, vault, fetchImpl: async (_, req) => {
    for (const value of Object.values(values)) assert.ok(!req.body.includes(value));
    const dossier = JSON.parse(JSON.parse(req.body).messages[1].content);
    assert.deepEqual(dossier.secretNames, Object.keys(values).slice(0, 2));
    return reply(JSON.stringify(approved));
  }, execImpl: async (cmd, args, opts) => {
    execCalls.push(cmd);
    assert.ok(!Object.hasOwn(opts.env || {}, "SUPABASE_DB_URL"));
    assert.ok(!Object.hasOwn(opts.env || {}, "OPENAI_API_KEY"));
    if (args.includes("deployments")) {
      assert.equal(opts.env.CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN);
      throw new Error(encodeURIComponent(values.CLOUDFLARE_API_TOKEN));
    }
    assert.ok(!opts.env?.CLOUDFLARE_API_TOKEN);
    return { stdout: "" };
  } };
  await assert.rejects(runBrokeredOperation(config), /REDACTED/);
  assert.deepEqual(reads, Object.keys(values).slice(0, 2));
  assert.ok(execCalls.includes("npx"));
  for (const fetchImpl of [async () => { throw new Error(); }, async () => reply("bad"), async () => reply(JSON.stringify({ ...approved, decision: "DENY" }))]) {
    execCalls.length = 0;
    await assert.rejects(runBrokeredOperation({ ...config, fetchImpl }));
    assert.deepEqual(execCalls, []);
  }
  const audit = await readFile(join(dir, "audit.jsonl"), "utf8");
  assert.ok(!audit.includes(encodeURIComponent(values.CLOUDFLARE_API_TOKEN)));
  assert.equal(JSON.parse(audit.trim().split("\n").at(-1)).llm, "DENY");
});

test("複数表現と汎用トークンを監査記録の前にもマスクする", async t => {
  const dir = await temp(t);
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  const raw = " dummy/danger? + ";
  const redact = createRedactor([raw, pem]);
  const examples = [raw, raw.trim(), encodeURIComponent(raw), Buffer.from(raw).toString("base64"), pem, pem.split("\n")[1],
    "sk-" + "example", "sbp_" + "example", "sb_secret_" + "example", "eyJdemo.abc.def"];
  for (const value of examples) assert.equal(redact(value), "[REDACTED]");
  assert.equal(redact("postgresql://demo:secret@localhost/db"), "postgresql://demo:[REDACTED]@localhost/db");
  await appendAudit({ reason: examples.join("|") }, redact, dir);
  const file = join(dir, "audit.jsonl");
  const content = JSON.parse(await readFile(file, "utf8"));
  for (const value of examples) assert.ok(!content.reason.includes(value));
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("Keychain 書込は stdin のみ。複数行と旧形式の生値を復元", async () => {
  let stored, write;
  const vault = new KeychainVault({ service: "test.synthetic", execImpl: async (command, args, opts) => {
    assert.equal(command, "security");
    if (args[0] === "-i") {
      write = { args, input: opts.input };
      stored = Buffer.from(/-X ([0-9a-f]+)/.exec(opts.input)[1], "hex").toString();
    }
    return { stdout: stored + "\n" };
  } });
  const value = "synthetic\nmultiline\n";
  await vault.set("TEST", value);
  assert.deepEqual(write.args, ["-i"]);
  assert.ok(!write.input.includes(value));
  assert.ok(!write.input.includes("-w"));
  assert.equal(await vault.get("TEST"), value);
  stored = "abcdef";
  assert.equal(await vault.get("TEST"), stored);
  await assert.rejects(vault.set("X\nX", "dummy"));
});
