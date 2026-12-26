// LocalDatabase の書き込み（save/delete/remove/erase で始まるメソッド）だけを調べる。
// database.record(...) と MemoryIndex 経由の書き込み（memory.remember/forget/reindex）は PR #22 のマージ後に加える。
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { iosSwiftFiles } from "./ios-swift-files.mjs";

const silentWrite = /\btry\?\s*(?:await\s+)?(?:\w+[?!]?\s*\.\s*)*database[?!]?\s*\.\s*(?:save|delete|remove|erase)\w*\s*\(/g;

export function findSilentWriteLines(source) {
  // raw・複数行文字列を優先し、開始時と同じ引用符と # で閉じる。エスケープした文字は読み飛ばす。
  const commentsAndStrings = /(?<hashes>#*)(?<quotes>"""|")(?:\\\k<hashes>[\s\S]|\\(?!\k<hashes>)|[^\\])*?\k<quotes>\k<hashes>|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  const code = source.replace(commentsAndStrings, part => part.replace(/[^\n]/g, " "));
  return Array.from(code.matchAll(silentWrite), match => code.slice(0, match.index).split("\n").length);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const failures = [];
  for (const { name, path } of iosSwiftFiles({ includeTests: false })) {
    for (const line of findSilentWriteLines(readFileSync(path, "utf8"))) {
      failures.push(`${name}:${line} で端末DBへの書き込み失敗を try? で握りつぶしている。do / catch で失敗をログに残すか、呼び出し元に throw する。`);
    }
  }

  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}
