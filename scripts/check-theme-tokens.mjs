import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Color(hex:) belongs only in the theme file. Views use Theme.<name>.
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

function hasLiteralDimmedOpacity(lines, index) {
  for (const match of lines[index].matchAll(/\.opacity\(/g)) {
    const argument = lines.slice(index).join("\n").slice(match.index + match[0].length);
    let depth = 1;
    for (const [token] of argument.matchAll(/[()]|\?\s*0\.\d+\s*:\s*1(?=\s*\))|\?\s*1\s*:\s*0\.\d+(?=\s*\))/g)) {
      if (token === "(") depth++;
      else if (token === ")") depth--;
      else return true;
      if (depth === 0) break;
    }
  }
  return false;
}

const failures = [];
const files = [];
walk(join(ROOT, "apps"), files);

for (const path of files) {
  const name = rel(path);
  if (!/\/ios\//.test(name) || name.endsWith("/Theme.swift") || name.includes("/Tests/")) continue;
  const isTest = name.split("/").some(part => part.endsWith("Tests")) || name.endsWith("Tests.swift");
  const lines = readFileSync(path, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (line.includes("Color(hex:")) {
      failures.push(
        `${name}:${index + 1} の Color(hex:) は Theme の外です。色は ios/Shared/Theme.swift にトークンを足し、ここでは Theme.<名前> を使ってください。`,
      );
    }
    const hasDisabled = line.includes(".disabled(") || lines[index - 1]?.includes(".disabled(");
    if (!isTest && hasDisabled && hasLiteralDimmedOpacity(lines, index)) {
      failures.push(`${name}:${index + 1} 無効のときの薄さは .dimmedWhenDisabled(...) を使ってください`);
    }
  });
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
