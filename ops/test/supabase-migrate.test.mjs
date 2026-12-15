import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execute } from "../broker/process.mjs";
import { MemoryVault } from "../broker/vault.mjs";
import { runBrokeredOperation } from "../broker/runner.mjs";
import { applyMigrations, baselineMigrations, planMigrations } from "../deploy/supabase-migrate.mjs";

test("実 PostgreSQL で全マイグレーション・部分 baseline・再実行・権限・drift を検証する", async t => {
  const root = resolve(import.meta.dirname, "../..");
  const dir = await mkdtemp("/tmp/fm-ops-pg-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, "data");
  await execute("initdb", ["-D", data, "-U", "postgres", "--locale=C", "-E", "UTF8", "-A", "trust"]);
  await execute("pg_ctl", ["-D", data, "-l", join(dir, "pg.log"), "-o", "-c listen_addresses='' -k " + dir, "-w", "start"]);
  const sql = async (args, input) => (await execute("psql",
    ["-XqAt", "-h", dir, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", ...args], { input })).stdout.trim();
  try {
    await sql(["-f", join(root, "backend/supabase/tests/bootstrap.sql")]);
    const migrationsDir = join(dir, "migrations");
    await cp(join(root, "backend/supabase/migrations"), migrationsDir, { recursive: true });
    const db = { dbUrl: "postgresql://postgres@localhost/postgres?host=" + encodeURIComponent(dir), migrationsDir, appliedBy: "ops-test", repoRoot: root, skipLocalTest: true };
    const first = await planMigrations(db);
    const files = (await readdir(migrationsDir)).filter(name => name.endsWith(".sql")).sort();
    assert.deepEqual(first.pending.map(file => file.filename), files);
    assert.equal(await sql(["-c", "select to_regclass('fm_private.schema_migrations') is null"]), "t");
    const planReviews = [];
    const planned = await runBrokeredOperation({
      operation: "db:migrate-plan", repoRoot: root, auditDir: join(dir, "audit"), vault: new MemoryVault({ SUPABASE_DB_URL: db.dbUrl }),
      fetchImpl: async (_, req) => {
        const dossier = JSON.parse(JSON.parse(req.body).messages[1].content);
        planReviews.push(dossier);
        return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "APPROVE", risk_level: "low", reason: "ok", checks: [] }) } }] });
      }
    });
    assert.equal(planReviews.length, 1);
    assert.equal(planReviews[0].operation, "db:migrate-plan");
    assert.match(planReviews[0].summary.action, /読み取りのみ/);
    assert.deepEqual(planned.pending.map(file => file.filename), files);
    const reviews = [];
    await assert.rejects(runBrokeredOperation({
      operation: "db:migrate-apply", repoRoot: root, auditDir: join(dir, "audit"), vault: new MemoryVault({ SUPABASE_DB_URL: db.dbUrl }),
      fetchImpl: async (_, req) => {
        assert.ok(!req.body.includes(db.dbUrl));
        const dossier = JSON.parse(JSON.parse(req.body).messages[1].content);
        reviews.push(dossier);
        const decision = dossier.pending ? "DENY" : "APPROVE";
        return Response.json({ choices: [{ message: { content: JSON.stringify({ decision, risk_level: "low", reason: "test review", checks: [] }) } }] });
      }
    }), /test review/);
    assert.deepEqual(reviews.map(r => r.operation), ["db:migrate-plan", "db:migrate-apply"]);
    assert.deepEqual(reviews[0].summary, planReviews[0].summary);
    assert.equal(reviews[1].pending.length, files.length);
    assert.equal(await sql(["-c", "select to_regclass('fm_private.schema_migrations') is null"]), "t");
    const existing = first.pending.slice(0, 2);
    for (const file of existing) await sql(["-f", join(migrationsDir, file.filename)]);
    const baseline = { ...db, throughVersion: existing.at(-1).version };
    assert.deepEqual((await baselineMigrations(baseline)).applied, existing.map(f => f.version));
    assert.deepEqual((await baselineMigrations(baseline)).applied, []);
    assert.deepEqual((await applyMigrations(db)).applied, first.pending.slice(existing.length).map(file => file.version));
    assert.deepEqual((await applyMigrations(db)).applied, []);
    assert.equal(await sql(["-c", "select count(*) from fm_private.schema_migrations"]), String(files.length));
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await sql(["-c", "select has_schema_privilege('" + role + "', 'fm_private','USAGE') or has_table_privilege('" + role + "','fm_private.schema_migrations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')"]), "f");
    }
    const broken = join(migrationsDir, "20261214000000_atomic_test.sql");
    for (const explicit of [false, true]) {
      const failingSql = "create table public.fm_atomic_test(id int);\nselect 1/0;\n";
      await writeFile(broken, explicit ? "begin;\n" + failingSql + "commit;" : failingSql);
      await assert.rejects(applyMigrations(db), /division by zero/);
      assert.equal(await sql(["-c", "select to_regclass('public.fm_atomic_test') is null"]), "t");
      assert.equal((await planMigrations(db)).pending.length, 1);
    }
    await rm(broken);
    await appendFile(join(migrationsDir, existing[0].filename), "\n-- drift\n");
    for (const run of [() => planMigrations(db), () => baselineMigrations(baseline), () => applyMigrations(db)]) await assert.rejects(run, /drift/);
  } finally {
    await execute("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  }
});
