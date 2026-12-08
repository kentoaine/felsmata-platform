import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ruleId = "felsmata/console-gateway";
const placementPath = "src/placement-log.ts";
const gatewayPath = "src/upstream-log.ts";
const placementLogger = `type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";
  export function logPlacementFailure(event: PlacementFailure): void { console.warn(event); }`;
const cwd = dirname(import.meta.dirname);
const eslint = new ESLint({
  cwd,
  overrideConfig: {
    languageOptions: {
      parserOptions: {
        projectService: existsSync(join(cwd, placementPath)) ? true : { allowDefaultProject: [placementPath] },
      },
    },
  },
});

async function lint(code: string, filePath = "src/http.ts") {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages;
}

async function expectGatewayError(code: string, filePath?: string) {
  const messages = (await lint(code, filePath))?.filter((message) => message.ruleId === ruleId);
  expect(messages).toHaveLength(1);
  expect(messages?.[0]?.severity).toBe(2);
  expect(messages?.[0]?.message).toMatch(/backend\/api\/src\/upstream-log\.ts.*logUpstreamStatus/);
}

describe("console の参照は共通のログ関数に限定する", () => {
  it.each([
    'globalThis.console.log("x")',
    'globalThis["console"].log("x")',
    'globalThis[`console`].log("x")',
    '(globalThis as typeof globalThis).console.log("x")',
    'const { console: c } = globalThis; c.log("x")',
    'const { "console": c } = globalThis; c.log("x")',
    'const c = console; c.log("x")',
    'export const consoleKind = typeof console;',
    'const { log } = console; log("x")',
    '(0, console).warn("x")',
    'global.console.log("x")',
    'window.console.log("x")',
    'self.console.log("x")',
  ])("共通のログ関数への修正を案内する (%#)", async (code) => {
    await expectGatewayError(code);
  });

  it.each([
    'declare const console: { log(...a: unknown[]): void }; console.log("x")',
    'declare let console: Console; console.log("x")',
    'declare var console: Console; console.log("x")',
    'declare function console(): void;',
    'declare class console {}',
    'const console = { log() {} }; console.log("x")',
    'function console() {}',
    'class console {}',
    'import console from "./logger";',
    'import * as console from "./logger";',
    'import { console } from "./logger";',
    'import { logger as console } from "./logger";',
  ])("console を値として宣言・インポートすると拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it.each([
    'import console from "node:console"; console.log("x")',
    'import { log } from "node:console"; log("x")',
    'import "console";',
    'export { log } from "console";',
    'export * from "node:console";',
    'await import("node:console");',
    'require("console");',
    'import logger = require("node:console");',
    'import { logger } from "hono/logger";',
  ])("console に書き込むモジュールを拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it.each([
    'import type { Console as console } from "node:console"; export type { console };',
    'import { type Console as console } from "node:console"; export type { console };',
    'export type C = typeof console;',
    'export type C = console.ConsoleConstructorOptions;',
    'export interface Tagged extends console.ConsoleConstructorOptions { tag: string; }',
    'export type GlobalConsole = typeof globalThis.console;',
  ])("型だけの参照は許可する (%s)", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it.each([
    'const g = globalThis; g.console.log("x")',
    '(0, globalThis).console.log("x")',
    '(globalThis.valueOf() as typeof globalThis).console.log("x")',
    'const g = globalThis.valueOf() as typeof globalThis; g.console.warn("x")',
    'self["valueOf"]()',
    'const getGlobal = globalThis.valueOf;',
    'globalThis.globalThis.console.log("x")',
    'import c = globalThis.console; c.log("x")',
    'Reflect.get(globalThis, "console").log("x")',
    'const { ...rest } = globalThis; rest.console.log("x")',
    'function f({ console: c } = globalThis) { c.log("x") }',
    'globalThis[key].log("x")',
    'globalThis["console" as never].log("x")',
    'Object.defineProperty(globalThis, "console", {});',
    'const g = Object.defineProperty(globalThis, "caches", {}); g.console.log("x");',
    'Object.getOwnPropertyDescriptor(globalThis, "self");',
    'Object.getOwnPropertyDescriptor(globalThis, "valueOf");',
    'Object.getOwnPropertyDescriptor(globalThis, key);',
    'function f(Object: ObjectConstructor) { Object.defineProperty(globalThis, "caches", {}); }',
    'read(global)',
    'const w = window',
    'const { fetch } = self',
    'globalThis in {}',
    'fetch.bind(globalThis)',
    'globalThis.fetch.bind(null, globalThis)',
    'globalThis.fetch.call(null, globalThis)',
    'fn.apply(globalThis, [])',
    'export function f(window: { fetch: typeof fetch }) { return window.fetch.bind(globalThis); }',
  ])("グローバルオブジェクトを間接的に参照すると拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it.each([
    'export const fetcher = globalThis.fetch;',
    'export const fetcher = globalThis["fetch"];',
    'export const fetcher = globalThis.globalThis.fetch;',
    'export const request = () => globalThis.fetch("https://example.test");',
    'export const timer = globalThis.setTimeout(() => undefined, 1);',
    'export const hasSelf = typeof self !== "undefined";',
    'export const hasCaches = "caches" in globalThis;',
    'export const b = globalThis.fetch.bind(globalThis);',
    'export const b = globalThis["fetch"].bind(globalThis);',
    'export const foo = (globalThis as unknown as { foo: string }).foo;',
    'Object.defineProperty(globalThis, "caches", { configurable: true });',
    'export const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");',
    'export const request = () => globalThis.fetch.call(globalThis, "x");',
    'export const request = () => globalThis.fetch.apply(globalThis, ["x"]);',
  ])("グローバルの存在確認と既知の通常プロパティの利用は許可する (%s)", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it.each([
    { open: "//", directive: "disable-next-line", suffix: ` ${ruleId}` },
    { open: "/*", directive: "disable", suffix: " */" },
  ])("無効化指示 $directive でも拒否する", async ({ open, directive, suffix }) => {
    const code = `${open} eslint-${directive}${suffix}\nconsole.log("x")`;
    await expectGatewayError(code);
  });

  it("配置失敗ログを別ファイルに追加しても拒否する", async () => {
    await expectGatewayError(placementLogger, placementPath);
  });

  it.each([
    "console.warn(event); console.warn(event);",
    "if (event) console.warn(event);",
    "const warn = console.warn; warn(event);",
    'console["warn"](event);',
    "globalThis.console.warn(event);",
    "console.warn({ event });",
  ])("配置失敗の警告は関数直下の決まった呼び出しに限る (%s)", async (body) => {
    await expectGatewayError(placementLogger.replace("console.warn(event);", body), gatewayPath);
  });

  it("共通のファイルでも別関数からの警告は拒否する", async () => {
    await expectGatewayError(placementLogger.replace("logPlacementFailure", "other"), gatewayPath);
  });

  it("共通のログ関数で同じ内容を二度出力すると拒否する", async () => {
    const code = `export function logUpstreamStatus(service: string, resource: string, status: number) {
      console.error(service, resource, status);
      console.error(service, resource, status);
    }`;
    await expectGatewayError(code, "src/upstream-log.ts");
  });

  it("ローカル変数の console と通常のプロパティは使える", async () => {
    const code = `export function sum(console: number, globalThis: { console: number }) {
      const obj = { console: 2 };
      return console + obj.console + globalThis["console"];
    }`;
    expect(await lint(code)).toEqual([]);
  });

  it("テストでは console.error の呼び出しを観測できる", async () => {
    const code = 'import { vi } from "vitest"; vi.spyOn(console, "error");';
    expect(await lint(code, "test/app.test.ts")).toEqual([]);
    await expectGatewayError(code);
  });

  it("vitest の名前空間からも console.error の呼び出しを観測できる", async () => {
    const code = 'import * as vitest from "vitest"; vitest.vi.spyOn(console, "error");';
    expect(await lint(code, "test/app.test.ts")).toEqual([]);
  });

  it.each([
    'vi.spyOn(globalThis, "fetch")',
    'vi.spyOn(globalThis, "fetch" as never)',
    'vi.spyOn((globalThis satisfies object), <never>"fetch")',
  ])("テストでは vitest で既知のグローバルを扱える (%s)", async (call) => {
    const code = `import { vi } from "vitest"; ${call};`;
    expect(await lint(code, "test/app.test.ts")).toEqual([]);
    await expectGatewayError(code);
  });

  it("テストでは fetch を関数に差し替えられる", async () => {
    const code = 'import { vi } from "vitest"; vi.stubGlobal("fetch", vi.fn());';
    expect(await lint(code, "test/app.test.ts")).toEqual([]);
  });

  it.each([
    'vi.spyOn(globalThis, "console")',
    'vi.spyOn(globalThis, "valueOf" as never)',
    'vi.spyOn(globalThis, "self")',
    'vi.spyOn(globalThis!, "window")',
    'vi.spyOn(globalThis, "globalThis")',
    'vi.spyOn(globalThis, "global")',
    'vi.spyOn(globalThis, key)',
    'vi.stubGlobal("g", globalThis)',
    'vi.stubGlobal("fetch", globalThis as unknown)',
    'vi.stubGlobal("console", globalThis)',
    'vi.stubGlobal(key, globalThis)',
  ])("テストでも console とグローバルの別名・動的なプロパティ名は拒否する (%s)", async (call) => {
    await expectGatewayError(`import { vi } from "vitest"; ${call};`, "test/app.test.ts");
  });

  it("vitest 以外の spyOn にグローバルを渡すと拒否する", async () => {
    const code = 'import { vi } from "./logger"; vi.spyOn(globalThis, "fetch");';
    await expectGatewayError(code, "test/app.test.ts");
  });

  it.each(["x", "vi"])("テストでも独自の %s.spyOn に console を渡すと拒否する", async (name) => {
    const code = `const ${name} = { spyOn(target: Console, key: keyof Console) { return target[key]; } };
      ${name}.spyOn(console, "error");`;
    await expectGatewayError(code, "test/app.test.ts");
  });
});

describe("上流エラーの識別子を第4引数に追加する条件", () => {
  const logger = `
    const services = ["PostgREST", "OpenAI"] as const;
    const resources = ["fm_tasks", "chat_completions"] as const;
    const errorKeys = ["code", "type"] as const;
    type ErrorFields = Partial<Record<typeof errorKeys[number], unknown>>;

    export function logUpstreamStatus(
      service: typeof services[number], name: typeof resources[number], status: number, error?: ErrorFields,
    ): void {
      if (!services.includes(service) || !Number.isInteger(status)) return;
      const resource = resources.find((known) => known === name) ?? "unknown";
      const identifiers: Partial<Record<typeof errorKeys[number], string>> = {};
      if (service === "OpenAI" && resource === "chat_completions") {
        for (const key of errorKeys) {
          const value = error?.[key];
          if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value)) identifiers[key] = value.slice(0, 64);
        }
      }
      const details = Object.keys(identifiers).length ? [identifiers] : [];
      console.error(service, resource, status, ...details);
    }
  `;

  it("検査した識別子と配置失敗のイベントを同じファイルで記録できる", async () => {
    expect(await lint(logger + placementLogger, gatewayPath)).toEqual([]);
    await expectGatewayError(logger, "src/http.ts");
  });

  it.each([
    ["Object.keys(identifiers).length ? [identifiers] : []", '[{ authorization: "Bearer x", body: "private" }]'],
    ["? [identifiers] : []", "? [error] : []"],
    ["= {};", "= { ...error };"],
    ['typeof value === "string" && ', ""],
    ["&& /^[a-zA-Z0-9_.-]+$/.test(value)", ""],
    ["/^[a-zA-Z0-9_.-]+$/", "/.*/"],
    ["value.slice(0, 64)", "value.slice(0, 65)"],
    ["error?.[key]", 'error?.["code"]'],
    ["const resource =", "error = other; const resource ="],
    ['["code", "type"]', '["code", "authorization"]'],
    ["const errorKeys", "export const errorKeys"],
    ["const errorKeys", "declare const errorKeys"],
    ['service === "OpenAI" && ', ""],
    ["for (const key", 'const errorKeys = ["authorization"]; for (const key'],
    ["const details", 'identifiers.code = "private"; const details'],
    ["const details", "Object.assign(identifiers, error); const details"],
    ["const details", "const alias = identifiers; Object.assign(alias, error); const details"],
    ["const details", "modify(identifiers); const details"],
    ["const identifiers:", "modify(errorKeys); const identifiers:"],
    ["const identifiers:", "eval(update); const identifiers:"],
    ["const identifiers:", "const Object = other; const identifiers:"],
    ["console.error", "details.push(error); console.error"],
    ["...details);", "...details); modify(identifiers);"],
    ["...details);", "...details); return details;"],
    ["const details", "let details"],
    ["...details", '{ body: "private" }'],
  ])("識別子の作り方や渡し方の変更を拒否する (%s → %s)", async (original, replacement) => {
    await expectGatewayError(logger.replace(original, replacement), gatewayPath);
  });
});

describe("API 全体の lint 対象", () => {
  const configuredESLint = new ESLint({ cwd });
  const js = "console.warn(event);";
  const ts = 'declare const event: "placement_record_failed"; console.warn(event);';
  const jsx = "<div>{console.warn(event)}</div>;";

  it.each([
    ["lib/placement-log.js", js],
    ["lib/placement-log.mjs", js],
    ["lib/placement-log.cjs", js],
    ["lib/placement-log.jsx", jsx],
    ["lib/placement-log.ts", ts],
    ["placement-log.ts", ts],
    ["src/placement-log.mts", ts],
    ["src/placement-log.cts", ts],
    ["src/placement-log.tsx", jsx],
  ])("%s でも配置失敗の直接ログを拒否する", async (filePath, code) => {
    const [result] = await configuredESLint.lintText(code, { filePath });
    expect(result?.messages).toEqual([expect.objectContaining({ ruleId, severity: 2 })]);
  });

  it.each(["src/http.ts", "test/app.test.ts"])("%s の型情報を使った lint を維持する", async (filePath) => {
    const [result] = await configuredESLint.lintText("Promise.resolve(1);", { filePath });
    expect(result?.messages).toContainEqual(expect.objectContaining({ ruleId: "@typescript-eslint/no-floating-promises", severity: 2 }));
  });
});
