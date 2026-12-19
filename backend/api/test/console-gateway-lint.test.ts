import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const ruleId = "felsmata/console-gateway";
const placementPath = "src/placement-log.ts";
const gatewayPath = "src/upstream-log.ts";
const placementType = 'type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";';
const placementLogger = `${placementType}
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

async function expectGatewayError(code: string, filePath?: string, count = 1) {
  const messages = (await lint(code, filePath))?.filter((message) => message.ruleId === ruleId);
  expect(messages).toHaveLength(count);
  for (const message of messages ?? []) {
    expect(message.severity).toBe(2);
    expect(message.message).toMatch(/backend\/api\/src\/upstream-log\.ts.*logUpstreamStatus.*logPlacementFailure.*logOauthRequest/);
  }
}

// 最初の検査は ESLint の設定と型情報の読み込みを含むため、各テストの制限時間に入れず準備として済ませる。
beforeAll(async () => {
  await lint(placementLogger, placementPath);
}, 60_000);

describe("console の参照は共通のログ関数に限定する", () => {
  it.each([
    'globalThis.console.log("x")',
    'globalThis["console"].log("x")',
    'globalThis[`console`].log("x")',
    '(globalThis as typeof globalThis).console.log("x")',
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
    'const m = await import("node:" + "console"); m.log("x");',
    'await import(`./${name}`);',
    'require("node:" + "console");',
    'require(name);',
    '(require as NodeRequire)(name);',
    'const load = require; load(name);',
    'require();',
  ])("文字列リテラルで指定されていないモジュールの読み込みを拒否する (%s)", async code => {
    await expectGatewayError(code);
  });

  describe.each(["src/http.ts", "test/app.test.ts"])("%s のモジュール読み込み", filePath => {
    it.each([
      'import { createRequire } from "node:module"; createRequire(import.meta.url)("node:console");',
      'import { createRequire } from "node:module"; createRequire(import.meta.url)("./upstream-log");',
      'import * as loaders from "module";',
      'import type { Module } from "node:module";',
      'export type Loader = import("node:module").Module;',
      'export { createRequire } from "node:module";',
      'await import(`node:module`);',
      'require("node:module");',
      'import loaders = require("node:module");',
    ])("ローダーを作る組み込みモジュールを拒否する (%s)", async code => {
      await expectGatewayError(code, filePath);
    });
  });

  it.each([
    'await import("./upstream-log");',
    'await import(`./upstream-log`);',
    'require("./upstream-log");',
    'require("./upstream-log" as const);',
  ])("通常の静的なモジュール指定はログ規則を通る (%s)", async code => {
    const messages = await lint(code);
    expect(messages?.filter(message => message.ruleId === ruleId)).toEqual([]);
  });

  it.each([
    'import type { Console as console } from "node:console"; export type { console };',
    'import { type Console as console } from "node:console"; export type { console };',
    'export type C = typeof console;',
    'export type C = console.ConsoleConstructorOptions;',
    'export interface Tagged extends console.ConsoleConstructorOptions { tag: string; }',
    'export type GlobalConsole = typeof globalThis.console;',
    'export type Tagged = { console: number };',
    'export interface Tagged { console: number; }',
  ])("型だけの参照は許可する (%s)", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it.each([
    'const { console: c } = globalThis; c.log("x")',
    'const { "console": c } = globalThis; c.log("x")',
    'const g = globalThis; g.console.log("x")',
    '(0, globalThis).console.log("x")',
    '(globalThis.valueOf() as typeof globalThis).console.log("x")',
    'const g = globalThis.valueOf() as typeof globalThis; g.console.warn("x")',
    'const { ...rest } = globalThis; rest.console.log("x")',
    'function f({ console: c } = globalThis) { c.log("x") }',
    'Object.defineProperty(globalThis, "g", { get(): typeof globalThis { return this as typeof globalThis; } }); (globalThis as unknown as { g: { console: Console } }).g.console.log("x");',
    'const g = Object.defineProperty(globalThis, "caches", {}); g.console.log("x");',
  ])("グローバルの間接参照と console プロパティへのアクセスをそれぞれ拒否する (%s)", async (code) => {
    await expectGatewayError(code, "src/http.ts", 2);
  });

  it.each([
    'self["valueOf"]()',
    'const getGlobal = globalThis.valueOf;',
    'globalThis.globalThis.console.log("x")',
    'import c = globalThis.console; c.log("x")',
    'Reflect.get(globalThis, "console").log("x")',
    'globalThis[key].log("x")',
    'globalThis["console" as never].log("x")',
    'Object.defineProperty(globalThis, "console", {});',
    'Object.getOwnPropertyDescriptor(globalThis, "self");',
    'Object.getOwnPropertyDescriptor(globalThis, "valueOf");',
    'Object.getOwnPropertyDescriptor(globalThis, key);',
    'Object.defineProperty(globalThis, "caches", { configurable: true });',
    'export const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");',
    'Object.getOwnPropertyDescriptors(globalThis);',
    'Object.defineProperties(window, {});',
    'Object.setPrototypeOf({}, self);',
    'Object.assign({}, global);',
    'globalThis.Object.bind(globalThis);',
    'globalThis.Reflect.get(globalThis, "g");',
    'Reflect.get(globalThis, "g");',
    'Reflect.set(globalThis, "g", 1);',
    'Reflect.defineProperty(globalThis, "g", {});',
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
    'export const foo = (globalThis as unknown as { foo: string }).foo;',
    'export const accessor = globalThis.__defineGetter__;',
    'export const prototype = window["__proto__"];',
    'export const constructor = self.constructor;',
    'export const me = global.globalThis.me;',
  ])("許可リストにないグローバルのプロパティを拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it("グローバルを返す getter の定義と、その getter の読み取りを両方拒否する", async () => {
    const code = [
      "type G = { __defineGetter__(k: string, f: () => unknown): void; me: Record<string, { log(m: string): void }> };",
      '(globalThis as unknown as G).__defineGetter__("me", function (this: unknown) { return this; });',
      '(globalThis as unknown as G).me["con" + "sole"].log("x");',
    ].join("\n");
    const messages = await lint(code);
    const lines = messages?.filter(message => message.ruleId === ruleId).map(message => message.line);
    expect(lines).toEqual(expect.arrayContaining([2, 3]));
  });

  it.each([
    "globalThis.crypto",
    "const owner = globalThis.crypto; owner",
    "const owner = globalThis.crypto; const alias = owner; alias",
    "const box = { owner: globalThis.crypto }; box.owner",
    "const box = [{ owner: globalThis.crypto }]; box[0].owner",
    "const { owner: alias } = { owner: globalThis.crypto }; alias",
    "const box = { items: [globalThis.crypto] }; const { items: [alias] } = box; alias",
    "const box = { x: {}, y: globalThis.crypto }; const alias = flag ? box.x : box.y; alias",
    "let owner; owner = globalThis.crypto; owner",
  ])("グローバル由来の値に対する動的なキーの読み取りを拒否する (%s)", async (receiver) => {
    await expectGatewayError(`${receiver}[key];`);
  });

  it.each([
    'export const sample = (globalThis as unknown as { performance: Record<number, number> }).performance[0];',
    'export function read(local: Record<string, number>, key: string) { const box = { owner: globalThis.crypto as unknown, local }; return box.local[key]; }',
  ])("既知の数値キーと通常オブジェクトの兄弟フィールドを読み取れる (%s)", async code => {
    expect(await lint(code)).toEqual([]);
  });

  it.each([
    'eval("0");',
    '(0, eval)("0");',
    'const run = eval; run("0");',
    'Function("return 0");',
    'new Function("return 0");',
    'export const prototype = Object.prototype;',
    'Object.getPrototypeOf({});',
    'Object.setPrototypeOf({}, null);',
    'Reflect.get({ count: 1 }, "count");',
    'Object.defineProperty(Object.prototype, "sample", {});',
    'Object.defineProperties(Object.prototype, {});',
    'Object.assign(Object.prototype, {});',
    'Object.prototype.__defineGetter__("sample", () => 1);',
    'Object.prototype.__defineSetter__("sample", () => undefined);',
    'globalThis.__defineSetter__("sample", () => undefined);',
  ])("動的コードの実行・組み込みのプロトタイプとリフレクションの利用を拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it("通常オブジェクトのプロパティは定義できる", async () => {
    expect(await lint('export const target = Object.defineProperty({}, "sample", { value: 1 });')).toEqual([]);
  });

  it.each([
    "fetch", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone",
    "caches", "crypto", "performance", "Response", "Request", "Headers", "URL", "URLSearchParams", "AbortController",
    "AbortSignal", "TextEncoder", "TextDecoder", "btoa", "atob",
  ])("許可リストの globalThis.%s は読み取れる", async (name) => {
    expect(await lint(`export const member: unknown = globalThis.${name};`)).toEqual([]);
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

  it("共通ファイル以外の logOauthRequest からの出力を拒否する", async () => {
    await expectGatewayError('export function logOauthRequest(): void { console.log({ event: "oauth_request" }); }');
  });

  it.each([
    "event: unknown",
    "event: string",
    "event: PlacementFailure, other: number",
    'event: PlacementFailure = "placement_record_failed"',
    "event?: PlacementFailure",
    "event: PlacementFailure<string>",
    "event: Events.PlacementFailure",
  ])("配置失敗ログの引数を %s に変更すると拒否する", async (parameter) => {
    await expectGatewayError(placementLogger.replace("event: PlacementFailure", parameter), gatewayPath);
  });

  it.each([
    "",
    'type PlacementFailure = "placement_record_failed" | "other";',
    'type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed" | string;',
    'type PlacementFailure = "placement_record_failed" | "placement_record_failed";',
    'import type { PlacementFailure } from "./events";',
    'namespace Events { export type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed"; }',
  ])("指定のトップレベルの union がなければ拒否する (%#)", async (declaration) => {
    await expectGatewayError(placementLogger.replace(placementType, declaration), gatewayPath);
  });

  it.each([
    "interface PlacementFailure {}",
    "class PlacementFailure {}",
    "enum PlacementFailure {}",
    'import type { PlacementFailure } from "./events";',
    placementType,
    "const PlacementFailure = 1;",
  ])("PlacementFailure に同名の宣言が加わると拒否する (%s)", async (declaration) => {
    await expectGatewayError(placementLogger + declaration, gatewayPath);
  });

  it("関数の型引数が PlacementFailure を隠すと拒否する", async () => {
    await expectGatewayError(placementLogger.replace("logPlacementFailure(", "logPlacementFailure<PlacementFailure>("), gatewayPath);
  });

  it.each([
    "console.warn(event); console.warn(event);",
    "if (event) console.warn(event);",
    "const warn = console.warn; warn(event);",
    'console["warn"](event);',
    "globalThis.console.warn(event);",
    "console.warn({ event });",
    'event = "placement_record_failed"; console.warn(event);',
  ])("配置失敗の警告は関数直下の決まった呼び出しに限る (%s)", async (body) => {
    await expectGatewayError(placementLogger.replace("console.warn(event);", body), gatewayPath);
  });

  it("共通のファイルでも別関数からの警告は拒否する", async () => {
    await expectGatewayError(placementLogger.replace("logPlacementFailure", "other"), gatewayPath);
  });

  it("ローカル引数の console とオブジェクトリテラルのキーは使える", async () => {
    expect(await lint("export function read(console: number) { return { console: console + 2 }; }")).toEqual([]);
  });

  it.each([
    'const obj = { console: 2 }; obj.console;',
    'function read(globalThis: { console: number }) { return globalThis["console"]; }',
    '(x as any).console;',
    'x["console"];',
    'x[`console`];',
    'const { console: c } = x;',
    '({ "console": c } = x);',
    'function read({ [`console`]: c }) { return c; }',
  ])("どのオブジェクトでも console プロパティの参照を拒否する (%s)", async (code) => {
    await expectGatewayError(code);
  });

  it.each([
    'globalThis.fetch = other;',
    'globalThis["count"] += 1;',
    '++window.count;',
    'self.count--;',
    'delete globalThis?.fetch;',
    'delete (globalThis.fetch<string>);',
    '({ fetch: globalThis.fetch } = other);',
    '[globalThis.fetch = other] = values;',
    '[...globalThis.globalThis.items] = values;',
    'for (global.fetch of values) {}',
  ])("グローバルオブジェクトのメンバーへの書き込みを拒否する (%s)", async (code) => {
    await expectGatewayError(code);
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
    import { Errors } from "@fivesheepco/cloudflare-apns2";
    const services = ["PostgREST", "OpenAI"] as const;
    const resources = ["fm_tasks", "chat_completions"] as const;
    const errorKeys = ["code", "type"] as const;
    type ErrorFields = Partial<Record<typeof errorKeys[number] | "reason", unknown>>;

    export function apnsReason(value: unknown): string | undefined {
      if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(value)) return undefined;
      const reasons: string[] = [
        ...Object.values(Errors), "UnrelatedKeyIdInToken", "BadEnvironmentKeyIdInToken", "ExpiredToken",
        "NetworkError", "MissingApnsKey",
      ];
      return reasons.includes(value) ? value : undefined;
    }

    export function logUpstreamStatus(
      service: typeof services[number], name: typeof resources[number], status: number, error?: ErrorFields,
    ): void {
      if (!services.includes(service) || !Number.isInteger(status)) return;
      const resource = resources.find((known) => known === name) ?? "unknown";
      const identifiers: Partial<Record<keyof ErrorFields, string>> = {};
      if (service === "OpenAI" && resource === "chat_completions") {
        for (const key of errorKeys) {
          const value = error?.[key];
          if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value)) identifiers[key] = value.slice(0, 64);
        }
      } else if (service === "APNs" && (resource === "voip_push" || resource === "background_push")) {
        const reason = apnsReason(error?.reason);
        if (reason !== undefined) identifiers.reason = reason;
      }
      const details = Object.keys(identifiers).length ? [identifiers] : [];
      console.error(service, resource, status, ...details);
    }
  `;

  it("検査した識別子と配置失敗のイベントを同じファイルで記録できる", async () => {
    expect(await lint(logger + placementLogger, gatewayPath)).toEqual([]);
    await expectGatewayError(logger, "src/http.ts");
  });

  const write = "identifiers.code = String(error?.code);";
  it.each([
    ["検査ループ内", "const value =", `${write} const value =`],
    ["検査ループ後", "const details =", `${write} const details =`],
    ["details の宣言後", "console.error", `${write} console.error`],
    ["console.error の後", "...details);", `...details); ${write}`],
  ])("%s の identifiers への書き込みを拒否する", async (_location, original, replacement) => {
    await expectGatewayError(logger.replace(original, replacement), gatewayPath);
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
    ["apnsReason(error?.reason)", "error?.reason"],
    ['service === "APNs" && ', ""],
    ['resource === "background_push"', "true"],
    ["/^[A-Za-z0-9_.-]{1,64}$/", "/.*/"],
    ["reasons.includes(value)", "true"],
    ['from "@fivesheepco/cloudflare-apns2"', 'from "./reasons"'],
    ["const services", 'Errors.network = "private"; const services'],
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

  beforeAll(async () => {
    await configuredESLint.lintText(ts, { filePath: "lib/placement-log.ts" });
  }, 60_000);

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
