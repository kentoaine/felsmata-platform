import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Theme.swift の外で Color(hex:) と無効時の薄さの直書きを検出する。
const ROOT = process.env.CHECK_ROOT ?? new URL("..", import.meta.url).pathname;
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

function codeLines(source) {
  const codeTokens = /\/\/[^\n]*|\/\*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g;
  const commentTokens = /\/\*|\*\//g;
  let commentDepth = 0;
  let start = 0;
  let code = "";
  while (start < source.length) {
    const tokens = commentDepth ? commentTokens : codeTokens;
    tokens.lastIndex = start;
    const match = tokens.exec(source);
    const chunk = source.slice(start, match?.index);
    code += commentDepth ? chunk.replace(/[^\n]+/g, " ") : chunk;
    if (!match) break;
    if (match[0] === "/*") commentDepth++;
    if (match[0] === "*/") commentDepth--;
    code += match[0].replace(/[^\n]+/g, " ");
    start = tokens.lastIndex;
  }
  return code.split("\n");
}

function hasLiteralDimmedOpacity(lines, index, offset) {
  const argument = lines.slice(index).join("\n").slice(offset);
  let depth = 1;
  for (const [token] of argument.matchAll(/[()]|\?\s*0\.\d+\s*:\s*1(?:\.0)?(?=\s*\))|\?\s*1(?:\.0)?\s*:\s*0\.\d+(?=\s*\))/g)) {
    if (token === "(") depth++;
    else if (token === ")") depth--;
    else return true;
    if (depth === 0) break;
  }
  return false;
}

function literalDimmingLines(lines) {
  // 括弧の内側は別のチェーンとして扱う。背景色などの修飾子は外側に含めない。
  const scopes = [[]];
  const opacities = [];
  lines.forEach((line, index) => {
    if (!line.trimStart().startsWith(".")) scopes[scopes.length - 1] = [];
    for (const match of line.matchAll(/\.(disabled|opacity)\(|[(){}\[\];]/g)) {
      const [token, name] = match;
      if (token === ";") {
        scopes[scopes.length - 1] = [];
        continue;
      }
      if (token === ")" || token === "}" || token === "]") {
        if (scopes.length > 1) scopes.pop();
        continue;
      }
      const disabledLines = scopes.at(-1);
      if (name === "disabled") disabledLines.push(index);
      if (name === "opacity" && /(?:^|[)}])\s*$/.test(line.slice(0, match.index))
          && hasLiteralDimmedOpacity(lines, index, match.index + token.length)) {
        opacities.push({ index, disabledLines });
      }
      scopes.push([]);
    }
  });
  return new Set(opacities
    .filter(({ index, disabledLines }) => disabledLines.some(other => Math.abs(index - other) <= 3))
    .map(({ index }) => index));
}

const failures = [];
const files = [];
walk(join(ROOT, "apps"), files);

for (const path of files) {
  const name = rel(path);
  if (!/\/ios\//.test(name) || name.endsWith("/Theme.swift") || name.includes("/Tests/")) continue;
  const isTest = name.split("/").some(part => part.endsWith("Tests")) || name.endsWith("Tests.swift");
  const lines = codeLines(readFileSync(path, "utf8"));
  const dimmedLines = isTest ? new Set() : literalDimmingLines(lines);
  lines.forEach((line, index) => {
    if (line.includes("Color(hex:")) {
      failures.push(
        `${name}:${index + 1} の Color(hex:) は Theme の外です。色は ios/Shared/Theme.swift にトークンを足し、ここでは Theme.<名前> を使ってください。`,
      );
    }
    if (dimmedLines.has(index)) {
      failures.push(`${name}:${index + 1} 無効のときの薄さは .dimmedWhenDisabled(...) を使ってください`);
    }
  });
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
