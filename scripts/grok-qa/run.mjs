import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, constants, copyFileSync, cpSync, existsSync, mkdtempSync, openSync, readdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkHead, get, prNumber, repository } from "./github.mjs";

export function buildEnvironment({ HOME, PATH, TMPDIR }) {
  const { username } = userInfo();
  return { HOME, PATH, TMPDIR, USER: username, LOGNAME: username, LANG: "en_US.UTF-8" };
}

const env = buildEnvironment(process.env);
function read(command, args, cwd) {
  return execFileSync(command, args, { cwd, env, timeout: 30000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

export function isCloudMac(platform, agent, hasRepos, sysctl) {
  return platform === "darwin" && agent === "1" && hasRepos &&
    sysctl("kern.hv_vmm_present") === "1" && /^VirtualMac\d+,\d+$/.test(sysctl("hw.model"));
}

export function choosePhone(devices) {
  const phones = Object.entries(devices).flatMap(([runtime, list]) => {
    const os = runtime.match(/\.SimRuntime\.iOS-(\d+)-(\d+)(?:-\d+)?$/);
    if (!os || Number(os[1]) < 18) return [];
    return list.filter(d => d.isAvailable && d.state === "Shutdown" && d.name.startsWith("iPhone")
      && !/felsmata/i.test(d.name)).map(d => ({ ...d, ios: os[1] + "." + os[2] }));
  });
  const phone = phones.sort((a, b) => b.ios.localeCompare(a.ios, "en", { numeric: true }))[0];
  if (!phone) throw new Error("BLOCKED: 対象となる停止中の iPhone がありません。");
  return phone;
}

export function verdict(exit, summary) {
  if (summary.failedTests > 0) return "FAIL";
  if (exit !== 0 || summary.result !== "Passed" || !Number.isSafeInteger(summary.passedTests) ||
      summary.passedTests < 1 || summary.skippedTests > 0 ||
      summary.failedTests !== 0 || summary.passedTests !== summary.totalTestCount) return "BLOCKED";
  return "PASS";
}

export function prepareProject(sha, dir = mkdtempSync(resolve(tmpdir(), "felsmata-qa-"))) {
  const root = "apps/felsmata/ios";
  const projectAndFixtures = [root, "backend/rhythm/fixtures"];
  if (/^(120000|160000) /m.test(read("git", ["ls-tree", "-r", sha, "--", ...projectAndFixtures])))
    throw new Error("BLOCKED: リンクまたはサブモジュールを確認してください。");
  const harness = ["project.qa.yml", "FELSMATAUITests"];
  read("git", ["archive", "--output=" + dir + "/ios.tar", sha, "--", ...projectAndFixtures,
    ...harness.map(file => ":(exclude)" + root + "/" + file)]);
  read("tar", ["-xf", "ios.tar"], dir);
  const cwd = resolve(dir, root);
  for (const file of harness) cpSync(resolve(import.meta.dirname, "../..", root, file), cwd + "/" + file,
    { recursive: true, force: false, errorOnExist: true });
  copyFileSync(cwd + "/Config/App.example.xcconfig", cwd + "/Config/App.xcconfig", constants.COPYFILE_EXCL);
  return cwd;
}

async function run(number, sha) {
  const sysctl = key => read("/usr/sbin/sysctl", ["-n", key]);
  if (!isCloudMac(process.platform, process.env.CURSOR_AGENT, existsSync("/agent/repos"), sysctl))
    throw new Error("BLOCKED: Grok Build の macOS VM 専用です。");
  const current = () => get("/pulls/" + number);
  const ref = () => read("git", ["ls-remote", "https://github.com/" + repository + ".git", "refs/pull/" + number + "/head"]).split("\t")[0];
  await checkHead(sha, current, ref);
  const head = read("git", ["rev-parse", "HEAD"]);
  const clean = () => !read("git", ["status", "--porcelain"]) && head === read("git", ["rev-parse", "HEAD"]);
  if (!clean()) throw new Error("BLOCKED: 作業ツリーに変更があります。");

  const cwd = prepareProject(sha);
  console.log("PR", number, sha, cwd);
  function logged(name, command, args) {
    const log = openSync(cwd + "/" + name + ".log", "wx", 0o600);
    try {
      return spawnSync(command, args, { cwd, env, timeout: 1800000, stdio: ["ignore", log, log] }).status;
    } finally { closeSync(log); }
  }
  if (logged("project", "xcodegen", ["generate", "--no-env", "--spec", "project.qa.yml"]) !== 0)
    throw new Error("BLOCKED: XcodeGen 失敗。VM 内で project.log を確認してください。");
  const phone = choosePhone(JSON.parse(read("xcrun", ["simctl", "list", "devices", "available", "-j"])).devices);
  console.log(read("xcodebuild", ["-version"]), phone.name, "iOS", phone.ios);
  const args = ["-project", "FELSMATA.xcodeproj", "-scheme", "FELSMATA", "-configuration", "Debug",
    "-destination", "platform=iOS Simulator,id=" + phone.udid, "-derivedDataPath", ".build/dd",
    "-onlyUsePackageVersionsFromResolvedFile", "-parallel-testing-enabled", "NO"];
  const build = (name, ...actions) => logged(name, "xcodebuild", [...args, ...actions]);
  if (build("build", "build-for-testing") !== 0) throw new Error("ビルド失敗。VM 内で build.log を確認してください。");
  console.log("build PASS");
  const results = [];
  for (const target of ["FELSMATATests", "FELSMATAUITests"]) {
    const path = target + ".xcresult";
    const exit = build(target, "test-without-building", "-only-testing:" + target, "-resultBundlePath", path);
    const summary = JSON.parse(read("xcrun", ["xcresulttool", "get", "test-results", "summary", "--path", path], cwd));
    const result = verdict(exit, summary);
    console.log(target, result, summary.passedTests, "/", summary.totalTestCount);
    results.push(result);
  }
  read("xcrun", ["xcresulttool", "export", "attachments", "--path", "FELSMATAUITests.xcresult",
    "--output-path", "screenshots"], cwd);
  if (!clean()) throw new Error("BLOCKED: 作業ツリーが変化しました。");
  await checkHead(sha, current, ref);
  const images = readdirSync(cwd + "/screenshots").filter(file => /\.(png|jpe?g|heic)$/i.test(file));
  if (images.length < 3) throw new Error("BLOCKED: UI の証跡が不足しています。");
  if (results.some(result => result !== "PASS")) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await run(prNumber(process.argv[2]), process.argv[3]); }
  catch (error) {
    console.error(error.message.split("\n")[0]);
    process.exitCode = 1;
  }
}
