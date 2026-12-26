import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execute } from "../broker/process.mjs";
import { scanContent, scanTrackedFiles } from "../secrets/leak-scan.mjs";

test("秘密ファイル名はバイナリでも検出し、許可する雛形を限定する", () => {
  for (const file of [".env", "foo/.env.local", ".env.example.local", "keys/AuthKey.p8", "a.pem", "b.key", "c.p12", "d.mobileprovision", "ios/App.xcconfig"]) {
    assert.equal(scanContent(file, Buffer.from([0])).length, 1);
  }
  for (const file of ["test/.env.example", ".env.sample", ".env.template", "ios/App.example.xcconfig"]) {
    assert.deepEqual(scanContent(file, ""), []);
  }
});

test("秘密形式ごとにファイル名とルールのみを報告する", () => {
  const dummy = "a".repeat(35);
  const cases = [
    ["-----BEGIN " + "RSA PRIVATE KEY-----", "private-key"],
    ["sk-ant-" + dummy, "anthropic-token"],
    ...["sk-", "sk-proj-", "sk-live-", "sk-svcacct-"].map(prefix => [prefix + dummy, "openai-token"]),
    ["AIza" + "A".repeat(35), "google-api-key"],
    ["sbp_" + dummy, "supabase-token"], ["sb_secret_" + dummy, "supabase-secret"],
    ["xoxb-" + dummy, "slack-token"], ["ghp_" + dummy, "github-token"], ["github_pat_" + dummy, "github-pat"],
    ["postgresql://test:" + dummy + "@db.example.org/db", "postgres-password"],
    ["postgres://test:" + dummy + "@localhost.example.org/db", "postgres-password"]
  ];
  for (const [value, rule] of cases) {
    assert.deepEqual(scanContent(".env.example", "sample=" + value), [{ file: ".env.example", rule }]);
    assert.deepEqual(scanContent("blob", Buffer.from("\0" + value)), []);
  }
  for (const host of ["localhost", "127.0.0.1", "example.invalid"])
    assert.deepEqual(scanContent("fixture", "postgres://demo:" + dummy + "@" + host + ":5432/db"), []);
});

test("移動前はインデックス、移動後は作業ファイルの内容を検査する", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "fm-leak-scan-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execute("git", args, { cwd });
  await git("init", "--quiet");
  await writeFile(join(cwd, "before.ts"), "sk-" + "a".repeat(35));
  await git("add", "before.ts");
  await rename(join(cwd, "before.ts"), join(cwd, "after.ts"));
  await writeFile(join(cwd, "after.ts"), "ghp_" + "a".repeat(35));
  await git("add", "--intent-to-add", "after.ts");
  assert.deepEqual(await scanTrackedFiles(cwd), [
    { file: "after.ts", rule: "github-token" },
    { file: "before.ts", rule: "openai-token" },
  ]);
});

test("実リポジトリの全追跡ファイルを検査する", async () => {
  assert.deepEqual(await scanTrackedFiles(resolve(import.meta.dirname, "../..")), []);
});
