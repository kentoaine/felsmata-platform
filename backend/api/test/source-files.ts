import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

const src = join(import.meta.dirname, "..", "src");
export const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter(path => path.endsWith(".ts"))
  .map(path => ({ path: path.split(sep).join("/"), code: readFileSync(join(src, path), "utf8") }));

export function filesWith(word: string) {
  return sources.filter(file => file.code.includes(word)).map(file => file.path).sort();
}
