import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("..", import.meta.url));
const skip = new Set([".git", "node_modules", "mocks", "DerivedData", ".build"]);

export function* iosSwiftFiles({ root = repository, includeTests = true } = {}) {
  function* walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (includeTests || !entry.name.includes("Tests")) yield* walk(path);
      } else if (entry.name.endsWith(".swift")) {
        const name = relative(root, path).split(sep).join("/");
        if (name.includes("/ios/")) yield { name, path };
      }
    }
  }
  yield* walk(join(root, "apps"));
}
