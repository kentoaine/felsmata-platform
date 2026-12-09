import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set([".git", "node_modules", "mocks", "DerivedData", ".build"]);
const silentWrite = /\btry\?\s*(?:await\s+)?(?:\w+[?!]?\s*\.\s*)*database[?!]?\s*\.\s*(?:save|delete|remove)\w*\s*\(/g;

function rel(path) {
  return relative(ROOT, path).split(sep).join("/");
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (lstatSync(path).isDirectory()) {
      if (!name.includes("Tests")) walk(path, out);
    } else if (name.endsWith(".swift")) out.push(path);
  }
}

const failures = [];
const files = [];
walk(join(ROOT, "apps"), files);

for (const path of files) {
  const name = rel(path);
  if (!name.includes("/ios/")) continue;
  const source = readFileSync(path, "utf8");
  const commentsAndStrings = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"/g;
  const code = source.replace(commentsAndStrings, part => part.replace(/[^\n]/g, " "));
  for (const match of code.matchAll(silentWrite)) {
    const line = code.slice(0, match.index).split("\n").length;
    failures.push(`${name}:${line} で端末DBへの書き込み失敗を try? で握りつぶしている。do / catch で失敗をログに残すか、呼び出し元に throw する。`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
