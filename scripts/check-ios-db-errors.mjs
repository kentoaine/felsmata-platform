// LocalDatabase の書き込み（save/delete/remove/erase で始まるメソッド）だけを調べる。
// database.record(...) と MemoryIndex 経由の書き込み（memory.remember/forget/reindex）は PR #22 のマージ後に加える。
import { readdirSync, readFileSync, lstatSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set([".git", "node_modules", "mocks", "DerivedData", ".build"]);
const silentWrite = /\btry\?\s*(?:await\s+)?(?:\w+[?!]?\s*\.\s*)*database[?!]?\s*\.\s*(?:save|delete|remove|erase)\w*\s*\(/g;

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

export function findSilentWriteLines(source) {
  // raw・複数行文字列を優先し、開始時と同じ引用符と # で閉じる。エスケープした文字は読み飛ばす。
  const commentsAndStrings = /(?<hashes>#*)(?<quotes>"""|")(?:\\\k<hashes>[\s\S]|\\(?!\k<hashes>)|[^\\])*?\k<quotes>\k<hashes>|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  const code = source.replace(commentsAndStrings, part => part.replace(/[^\n]/g, " "));
  return Array.from(code.matchAll(silentWrite), match => code.slice(0, match.index).split("\n").length);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const failures = [];
  const files = [];
  walk(join(ROOT, "apps"), files);

  for (const path of files) {
    const name = rel(path);
    if (!name.includes("/ios/")) continue;
    for (const line of findSilentWriteLines(readFileSync(path, "utf8"))) {
      failures.push(`${name}:${line} で端末DBへの書き込み失敗を try? で握りつぶしている。do / catch で失敗をログに残すか、呼び出し元に throw する。`);
    }
  }

  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}
