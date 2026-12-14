import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../broker/process.mjs";
import { inspectMigrationSql, sqlViews } from "../broker/policy.mjs";

const history = "fm_private.schema_migrations";
const lock = "select pg_advisory_lock(734150219);";
const unlock = "select pg_advisory_unlock(734150219);";
const bootstrap = `begin;
create schema if not exists fm_private;
revoke all on schema fm_private from public, anon, authenticated;
create table if not exists fm_private.schema_migrations (
  version text primary key, filename text not null, sha256 text not null,
  applied_at timestamptz not null default now(), applied_by text not null
);
revoke all on table fm_private.schema_migrations from public, anon, authenticated;
commit;`;

function connection(dbUrl) {
  const url = new URL(dbUrl);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("PostgreSQL の接続先が必要です。");
  const env = {
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""), PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password), PGCONNECT_TIMEOUT: "15", PGPASSFILE: "/dev/null"
  };
  const params = { sslmode: "PGSSLMODE", sslrootcert: "PGSSLROOTCERT", host: "PGHOST" };
  for (const [key, value] of url.searchParams) {
    if (!Object.hasOwn(params, key)) throw new Error("未対応の DB 接続パラメーターです。");
    env[params[key]] = value;
  }
  if (!env.PGHOST || !env.PGDATABASE || !env.PGUSER) throw new Error("DB 接続先のホスト・DB 名・ユーザーが必要です。");
  return env;
}

async function psql(execImpl, dbUrl, input, commands = []) {
  const { stdout } = await execImpl("psql", ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-f", "-", ...commands], {
    env: connection(dbUrl), input: "set standard_conforming_strings = on;\n" + input
  });
  return stdout.trim();
}

export async function readMigrations(dir) {
  const files = (await readdir(dir)).filter(name => name.endsWith(".sql")).sort();
  const seen = new Set();
  return Promise.all(files.map(async filename => {
    const match = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(filename);
    if (!match || seen.has(match[1])) throw new Error("マイグレーションの名前または版が不正です。");
    seen.add(match[1]);
    const contents = await readFile(join(dir, filename));
    return { version: match[1], filename, sha256: createHash("sha256").update(contents).digest("hex"), sql: contents.toString("utf8") };
  }));
}

export async function planMigrations({ dbUrl, migrationsDir, execImpl = execute }) {
  const files = await readMigrations(migrationsDir);
  const output = await psql(execImpl, dbUrl, `begin read only;
select pg_advisory_xact_lock(734150219);
select to_regclass('${history}') is not null as present \\gset
\\if :present
select json_build_object('version',version,'filename',filename,'sha256',sha256) from ${history} order by version;
\\endif
commit;`);
  const records = output ? output.split("\n").map(line => JSON.parse(line)) : [];
  const byVersion = new Map(files.map(file => [file.version, file]));
  for (const record of records) {
    const local = byVersion.get(record.version);
    if (local?.filename !== record.filename || local.sha256 !== record.sha256) throw new Error("適用履歴の drift を検出しました: " + record.version);
    byVersion.delete(record.version);
  }
  return { pending: [...byVersion.values()], records };
}

const literal = value => "'" + value.replaceAll("'", "''") + "'";
const identity = ({ version, filename, sha256 }) => ({ version, filename, sha256 });

function migrationTransaction(file, insert, baseline) {
  if (baseline) return "begin;\n" + insert + "\ncommit;";
  // 既存の明示トランザクションでは末尾の COMMIT の直前で履歴を記録する。
  const { top } = sqlViews(file.sql);
  const controls = [...top.matchAll(/(?:^|(?<=;))\s*(begin|commit|end|rollback|abort|start\s+transaction|prepare\s+transaction)\b/gi)];
  if (controls.length) {
    const end = /\bcommit\s*;\s*$/i.exec(top);
    if (controls.length !== 2 || !/^\s*begin\s*;/i.test(top) || !end)
      throw new Error("明示トランザクションは1ファイル1組にしてください: " + file.filename);
    return file.sql.slice(0, end.index) + insert + "\n" + file.sql.slice(end.index);
  }
  return "begin;\n" + file.sql + "\n" + insert + "\ncommit;";
}

async function recordMigrations({ dbUrl, migrationsDir, appliedBy, throughVersion, reviewedPending, execImpl = execute }) {
  const { pending, records } = await planMigrations({ dbUrl, migrationsDir, execImpl });
  if (throughVersion && ![...pending, ...records].some(f => f.version === throughVersion)) throw new Error("--through の版がありません。");
  const selected = pending.filter(f => !throughVersion || f.version <= throughVersion);
  if (reviewedPending && JSON.stringify(selected.map(identity)) !== JSON.stringify(reviewedPending.map(identity)))
    throw new Error("審査後に適用計画が変わりました。再実行してください。");
  inspectMigrationSql(selected);
  if (!selected.length) return { applied: [] };
  const script = [lock, bootstrap];
  const expected = literal(JSON.stringify(records));
  script.push(`do $guard$ begin
    if (select coalesce(jsonb_agg(jsonb_build_object('version',version,'filename',filename,'sha256',sha256) order by version),'[]'::jsonb) from ${history}) <> ${expected}::jsonb then
      raise exception 'migration history changed; rerun plan';
    end if; end $guard$;`);
  const dir = await mkdtemp(join(tmpdir(), "fm-reviewed-sql-"));
  try {
    const commands = [];
    for (const file of selected) {
      const values = [file.version, file.filename, file.sha256, appliedBy].map(literal).join(", ");
      const insert = `insert into ${history} (version, filename, sha256, applied_by) values (${values});`;
      const snapshot = join(dir, file.filename);
      await writeFile(snapshot, migrationTransaction(file, insert, !!throughVersion), { mode: 0o600 });
      commands.push("-f", snapshot);
    }
    await psql(execImpl, dbUrl, script.join("\n"), [...commands, "-c", unlock]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { applied: selected.map(file => file.version) };
}

export async function baselineMigrations(options) {
  if (!/^\d{14}$/.test(options.throughVersion ?? "")) throw new Error("--through に14桁の版が必要です。");
  return recordMigrations(options);
}

export async function applyMigrations({ skipLocalTest = false, repoRoot, ...options }) {
  if (!skipLocalTest) await execute("sh", ["backend/supabase/tests/run.sh"], { cwd: repoRoot });
  return recordMigrations({ ...options, throughVersion: undefined });
}
