import { relative, resolve, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { sources } from "./source-files";

const root = resolve(import.meta.dirname, "../src");

function runtimeImports(path: string, code: string) {
  const file = resolve(root, path);
  const { outputText } = ts.transpileModule(code, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  const js = ts.createSourceFile(file, outputText, ts.ScriptTarget.ES2022);
  return js.statements.flatMap(statement => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || !from.text.startsWith(".")) return [];
    const options = { moduleResolution: ts.ModuleResolutionKind.Bundler };
    const target = ts.resolveModuleName(from.text, file, options, ts.sys).resolvedModule;
    if (!target) throw new Error(`${path} から ${from.text} を読み込めません。`);
    return [relative(root, target.resolvedFileName).split(sep).join("/")];
  });
}

function checkImports(files: typeof sources) {
  const graph = new Map(files.map(({ path, code }) => [path, runtimeImports(path, code)]));
  const done = new Set<string>();
  const stack: string[] = [];
  function visit(path: string) {
    if (done.has(path)) return;
    const start = stack.indexOf(path);
    if (start !== -1) throw new Error([...stack.slice(start), path].join(" → "));
    stack.push(path);
    for (const dependency of graph.get(path) ?? []) visit(dependency);
    stack.pop();
    done.add(path);
  }
  for (const path of graph.keys()) visit(path);
}

it("再エクスポートを通る循環を検出し、型だけの参照は許可する", () => {
  const entry = { path: "index.ts", code: 'export { value } from "./models";' };
  const models = { path: "models.ts", code: 'import "./index";' };
  expect(() => { checkImports([entry, models]); }).toThrow("index.ts → models.ts → index.ts");
  checkImports([entry, { ...models, code: 'import type { Value } from "./index";' }]);
});

it("API の静的な実行時依存に循環がない", () => {
  checkImports(sources);
});
