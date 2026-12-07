import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Blocks two ways a prototype grows back into the app:
// 1. a mocks/ or prototype directory inside app or backend source
// 2. a Swift file or image under apps/*/ios that is a byte copy of one under apps/*/mocks
const ROOT = new URL("..", import.meta.url).pathname;
const IMAGE_OR_SWIFT = new Set([".swift", ".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const SKIP = new Set([".git", "node_modules", "DerivedData", ".build", ".wrangler"]);

function rel(path) {
  return relative(ROOT, path).split(sep).join("/");
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) walk(path, out);
    else out.push(path);
  }
}

const failures = [];
const files = [];
walk(ROOT, files);

const sourceRoot = /^(apps\/[^/]+\/(ios|src)|backend)(\/|$)/;
const forbiddenSegment = /^(mocks?|prototypes?)$/i;

for (const path of files) {
  const name = rel(path);
  if (!sourceRoot.test(name)) continue;
  const parts = name.split("/");
  if (parts.some((part) => forbiddenSegment.test(part))) {
    failures.push(
      `${name} はアプリのソースの中にあります。モックとプロトタイプは apps/<name>/mocks/<内容>-<日付>/ に置き、ios・src・backend の中には置かないでください。`,
    );
  }
}

function hashOf(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const iosByHash = new Map();
for (const path of files) {
  const name = rel(path);
  if (!name.startsWith("apps/") || !name.includes("/ios/")) continue;
  const dot = name.lastIndexOf(".");
  if (!IMAGE_OR_SWIFT.has(name.slice(dot))) continue;
  const hash = hashOf(path);
  const list = iosByHash.get(hash) ?? [];
  list.push(name);
  iosByHash.set(hash, list);
}

for (const path of files) {
  const name = rel(path);
  if (!name.startsWith("apps/") || !name.includes("/mocks/")) continue;
  const dot = name.lastIndexOf(".");
  if (!IMAGE_OR_SWIFT.has(name.slice(dot))) continue;
  const copies = iosByHash.get(hashOf(path));
  if (!copies) continue;
  for (const iosName of copies) {
    failures.push(
      `${iosName} と ${name} は同じ内容です。モックにコピーを置かず、アプリのファイルを指してください（Xcode のソース path、または画像なら相対シンボリックリンク）。`,
    );
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
