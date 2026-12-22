import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { checkHead, get, prNumber, repository } from "./grok-qa/github.mjs";
import { inbox, summarize } from "./grok-qa/inbox.mjs";
import { buildEnvironment, choosePhone, isCloudMac, verdict } from "./grok-qa/run.mjs";

const sha = "a".repeat(40);
const repo = { full_name: repository };
const pr = { number: 7, state: "open", head: { sha, repo }, base: { repo } };

test("XcodeGen に OS の実行ユーザーを渡し、親の任意の変数は渡さない", () => {
  const env = buildEnvironment({ PATH: "/bin", NODE_OPTIONS: "unexpected", EXTRA: "unexpected" });
  assert.ok(env.USER && env.USER === env.LOGNAME);
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "LOGNAME", "PATH", "TMPDIR", "USER"]);
});

test("物理 Mac や通常の仮想マシンでは GitHub や Xcode に進まない", () => {
  const mac = key => ({ "kern.hv_vmm_present": "1", "hw.model": "VirtualMac2,1" })[key];
  assert.ok(isCloudMac("darwin", "1", true, mac));
  assert.equal(isCloudMac("linux", "1", true, mac), false);
  assert.equal(isCloudMac("darwin", "1", false, mac), false);
  assert.equal(isCloudMac("darwin", undefined, true, mac), false);
  assert.equal(isCloudMac("darwin", "1", true, () => "0"), false);
  assert.equal(isCloudMac("darwin", "1", true, key => key === "hw.model" ? "Mac16,10" : "1"), false);
  assert.throws(() => execFileSync(process.execPath, ["scripts/grok-qa/run.mjs", "7", sha],
    { env: { PATH: "" }, stdio: "pipe" }),
    error => error.status === 1 && error.stderr.toString().includes("macOS VM 専用"));
});

test("同一リポジトリ、open、依頼時の完全な head SHA が必須", () => {
  assert.equal(prNumber("7"), 7);
  for (const value of ["7/../", "0", "-1", "7?"]) assert.throws(() => prNumber(value));
  checkHead(pr, sha);
  assert.throws(() => checkHead({ ...pr, state: "closed" }, sha), /BLOCKED/);
  assert.throws(() => checkHead({ ...pr, head: { sha, repo: null } }, sha), /BLOCKED/);
  assert.throws(() => checkHead(pr, sha.slice(0, 7)), /STALE/);
  assert.throws(() => checkHead(pr, "b".repeat(40)), /STALE/);
});

test("起動中、保護端末、古い OS、利用不可を除いた iPhone を選ぶ", () => {
  const phone = { name: "iPhone 17", isAvailable: true, state: "Shutdown" };
  const devices = { "com.apple.CoreSimulator.SimRuntime.iOS-26-6": [
    { ...phone, state: "Booted" }, { ...phone, name: "iPhone FELSMATA" }, { ...phone, isAvailable: false }
  ], "com.apple.CoreSimulator.SimRuntime.iOS-17-6": [phone] };
  assert.throws(() => choosePhone(devices), /BLOCKED/);
  assert.equal(choosePhone({ ...devices, "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [phone] }).ios, "27.2");
});

test("両方のテストで終了コードと件数を照合し、未実行を成功にしない", () => {
  const pass = { passedTests: 1, totalTestCount: 1, failedTests: 0, result: "Passed" };
  assert.equal(verdict(0, pass), "PASS");
  assert.equal(verdict(65, { ...pass, failedTests: 1 }), "FAIL");
  assert.equal(verdict(null, pass), "BLOCKED");
  assert.equal(verdict(0, { ...pass, skippedTests: 1 }), "BLOCKED");
  assert.equal(verdict(0, { ...pass, totalTestCount: 2 }), "BLOCKED");
  assert.equal(verdict(0, { ...pass, totalTestCount: 0, passedTests: 0 }), "BLOCKED");
});

test("古い SHA・別 PR・第三者の PASS を採用せず現在の最新報告を選ぶ", () => {
  const user = { type: "Bot", login: "cursor[bot]" };
  const pass = { user, body: "FELSMATA-QA #7 " + sha + " PASS\nOK", created_at: "2026-01-01" };
  const invalid = [{ ...pass, path: "feature.swift" }, { ...pass, user: { type: "User" } }, { ...pass, body: pass.body.replace("#7", "#1") },
    { ...pass, body: pass.body.replace(sha, "b".repeat(40)) }];
  assert.equal(summarize(pr, invalid).currentReport, null);
  assert.equal(summarize({ ...pr, state: "closed" }, [pass]).currentReport, null);
  assert.equal(summarize({ ...pr, head: { sha, repo: null } }, [pass]).currentReport, null);
  const fail = { ...pass, body: pass.body.replace("PASS", "FAIL"), created_at: "2026-01-02" };
  assert.equal(summarize(pr, [fail, ...invalid, pass]).currentReport.status, "FAIL");
});

test("ページをまたいだ open Issue と通常・レビュー・行コメントを GET だけで取得", async () => {
  const result = await inbox(7, async (url, options) => {
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, "error");
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/issues")) return Response.json(searchParams.get("page") === "1"
      ? Array(100).fill({ pull_request: {} }) : [{ number: 1 }]);
    if (pathname.endsWith("/pulls/7")) return Response.json(pr);
    return Response.json([{ created_at: "2026-01-02", body: pathname }]);
  });
  assert.deepEqual(result.issues.map(item => item.number), [1]);
  assert.equal(new Set(result.comments.map(item => item.body)).size, 3);
  await assert.rejects(get("/issues", async () => new Response(null, { status: 403 })), /HTTP 403/);
});
