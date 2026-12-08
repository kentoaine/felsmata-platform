import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";

// One screen file past this is several views. Move a type into its own file.
// Test files share the limit so unrelated suites don't pile up in LogicTests.swift.
const LIMIT = 400;
const ROOT = new URL("..", import.meta.url).pathname;
const SKIP = new Set([".git", "node_modules", "mocks", "DerivedData", ".build"]);

function rel(path) {
  return relative(ROOT, path).split(sep).join("/");
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (lstatSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".swift")) out.push(path);
  }
}

const failures = [];
const files = [];
walk(join(ROOT, "apps"), files);

for (const path of files) {
  const name = rel(path);
  const parts = name.split("/");
  const iosIndex = parts.indexOf("ios");
  if (iosIndex === -1) continue;
  const lines = (readFileSync(path, "utf8").match(/\n/g) ?? []).length;
  if (lines > LIMIT) {
    const advice = parts.slice(iosIndex + 1).some(part => part.endsWith("Tests"))
      ? "テストスイート（struct ...Tests）を同じテストディレクトリ内の専用ファイルに移し、トピックに合わせて TimelineTests.swift のように命名してください。追加したファイルが FELSMATA.xcodeproj の FELSMATATests ターゲットに入っているか確かめてください。"
      : "同じディレクトリに view の型を分けて、ファイルを分割してください。";
    failures.push(`${name} は ${lines} 行あります（上限 ${LIMIT}）。${advice}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
