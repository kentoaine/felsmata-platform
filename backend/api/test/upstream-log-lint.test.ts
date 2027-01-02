import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: dirname(import.meta.dirname) });
const loggerPath = "src/upstream-log.ts";
const guard = "if (!services.includes(service) || !Number.isInteger(status)) return;";
const resourceLookup = 'const resource = resources.find((known) => known === name) ?? "unknown";';
const logger = `const services = ["PostgREST", "OpenAI"] as const;
const resources = ["fm_tasks", "chat_completions"] as const;

export function logUpstreamStatus(service: typeof services[number], name: typeof resources[number], status: number): void {
  ${guard}
  ${resourceLookup}
  console.error(service, resource, status);
}
`;
const detailsDefinition = "const details = Object.keys(identifiers).length ? [identifiers] : [];";
const withDetails = readFileSync(join(import.meta.dirname, "..", loggerPath), "utf8");
const gatewayError: unknown = expect.objectContaining({ ruleId: "felsmata/console-gateway" });

async function lint(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages;
}

// 最初の検査は ESLint の設定と型情報の読み込みを含むため、各テストの制限時間に入れず準備として済ませる。
beforeAll(async () => {
  await lint(logger, loggerPath);
}, 60_000);

describe("上流の HTTP 失敗を記録する console.error の例外", () => {
  it("専用ファイルの logUpstreamStatus で列挙値とステータスを記録できる", async () => {
    expect(await lint(logger, loggerPath)).toEqual([]);
  });

  it("検査済みの details だけを追加できる", async () => {
    expect(await lint(withDetails, loggerPath)).toEqual([]);
    expect(await lint(withDetails.replaceAll("details", "body"), loggerPath)).toContainEqual(gatewayError);
  });

  it.each([
    withDetails.replace(detailsDefinition, "const details = [body];").replace("const identifiers", "const body"),
    withDetails.replace("const details", "let details"),
    withDetails.replace("? [identifiers]", "? [resource]"),
    withDetails.replace(": [];", ": [resource];"),
    withDetails.replace("status: number", "status: number, details: unknown[]").replace(detailsDefinition, ""),
    withDetails.replace(detailsDefinition, `{ ${detailsDefinition} }`),
    withDetails.replace(detailsDefinition, `${detailsDefinition} details = [resource];`),
  ])("details の別の定義や代入を拒否する (%#)", async (code) => {
    expect(await lint(code, loggerPath)).toContainEqual(gatewayError);
  });

  it("専用ファイルでも別関数からのログは拒否する", async () => {
    const other = `export function other(token: string, status: number): void {
      const source = token;
      console.error(source, status);
    }`;
    expect(await lint(logger + other, loggerPath)).toEqual([gatewayError]);
    expect(await lint(logger.replace("logUpstreamStatus", "other"), loggerPath)).toEqual([gatewayError]);
  });

  it("許可した関数でも列挙値以外の式を出力する呼び出しは拒否する", async () => {
    const withPath = logger.replace("console.error(service, resource, status)", 'console.error(service, resource + "/path", status)');
    expect(await lint(withPath, loggerPath)).toEqual([gatewayError]);
  });

  it("許可した関数でも同じログを二度出力すると拒否する", async () => {
    const output = "console.error(service, resource, status);";
    expect(await lint(logger.replace(output, `${output}\n${output}`), loggerPath)).toEqual([gatewayError]);
  });

  it("resource を初期化する前の出力を拒否する", async () => {
    const output = "console.error(service, resource, status);";
    const beforeLookup = logger.replace(output, "").replace(resourceLookup, `${output}\n${resourceLookup}`);
    expect(await lint(beforeLookup, loggerPath)).toContainEqual(gatewayError);
  });

  it.each(["src/http.ts", "src/db.ts"])("%s では同じ名前の関数でもログを拒否する", async (filePath) => {
    expect(await lint(logger, filePath)).toEqual([gatewayError]);
  });
});

describe.each([["3引数", logger], ["4引数", withDetails]])("%s の上流ログの束縛", (_name, source) => {
  it.each([
    ["削除", source.replace(guard, "")],
    ["ログの後へ移動", source.replace(guard, "").replace(/(console\.error\([^;]+;)/, `$1\n${guard}`)],
    ["先頭に別の文を挿入", source.replace(guard, `inspect();\n${guard}`)],
    ["resource の後に別の文を挿入", source.replace(resourceLookup, `${resourceLookup}\ninspect();`)],
    ["末尾に別の文を追加", source.replace(/(console\.error\([^;]+;)(\s*})/, "$1\ninspect();$2")],
    ["ログの文を削除", source.replace(/console\.error\([^;]+;/, "")],
  ])("ガードと文の並びを固定する（%s）", async (_change, code) => {
    expect(await lint(code, loggerPath)).toContainEqual(gatewayError);
  });

  it.each([
    ["service: typeof services[number]", "service: string"],
    ["name: typeof resources[number]", "name: string"],
    ["typeof resources[number]", "typeof services[number]"],
    ["status: number", "status: unknown"],
    ["const resource =", "let resource ="],
    [resourceLookup, 'const resource = JSON.stringify(name);'],
    ["known === name", "known !== name"],
    ['?? "unknown"', "?? name"],
    [resourceLookup, `{ ${resourceLookup} }`],
    [resourceLookup, `const resources = ["other"] as const; ${resourceLookup}`],
    ["const services =", "let services ="],
    ["const resources =", "let resources ="],
  ])("%s を %s に変えると拒否する", async (original, replacement) => {
    expect(await lint(source.replace(original, replacement), loggerPath)).toContainEqual(gatewayError);
  });

  it.each([
    'service = "OpenAI";',
    'name = "fm_tasks";',
    "status++;",
    "resource = JSON.stringify(name) as never;",
    "({ status } = response);",
    "[name] = values;",
    'eval("status = 0");',
    "function nested(service: string) { return service; }",
    '{ const resource = "private"; }',
    "try { run(); } catch (status) { throw status; }",
    "for (const name of values) {}",
    "function nested() { var identifiers; }",
    "{ function details() {} }",
    "{ class error {} }",
    "const nested = (errorKeys: string[]) => errorKeys;",
  ])("関数内の書き込み・同名の宣言を拒否する (%s)", async statement => {
    expect(await lint(source.replace(resourceLookup, `${resourceLookup}\n${statement}`), loggerPath))
      .toContainEqual(gatewayError);
  });

  it.each(["services", "resources"])("トップレベルの %s とその要素への書き込みを拒否する", async name => {
    expect(await lint(`${source}\n${name} = [];`, loggerPath)).toContainEqual(gatewayError);
    expect(await lint(`${source}\n${name}[0] = "other";`, loggerPath)).toContainEqual(gatewayError);
  });
});

describe.each(["logPlacementFailure", "logUpstreamStatus", "logOauthRequest", "logDayHarness"])("%s の宣言", name => {
  it.each([
    ["オーバーロード", `export function ${name}(value: string): void;`],
    ["declare function", `export declare function ${name}(value: string): void;`],
    ["名前空間とのマージ", `export namespace ${name} { export type Tag = string; }`],
    ["別スコープの宣言", `export function nested() { function ${name}() {} return ${name}; }`],
  ])("実装以外の同名宣言を拒否する（%s）", async (_kind, declaration) => {
    const marker = `export function ${name}(`;
    expect(await lint(withDetails.replace(marker, `${declaration}\n${marker}`), loggerPath)).toContainEqual(gatewayError);
  });

  it("実装のない declare function を拒否する", async () => {
    expect(await lint(`export declare function ${name}(value: string): void;`, loggerPath)).toContainEqual(gatewayError);
  });
});

it.each([
  "const Number = { isInteger: (_: unknown) => true };",
  'import { math as Math } from "./helpers";',
  "function nested(Array: unknown) { return Array; }",
  "type String = string;",
  "export const { JSON } = parser;",
  "namespace helpers { export const Object = {}; }",
])("専用ファイル全体で組み込み名の宣言を拒否する（%s）", async declaration => {
  expect(await lint(`${declaration}\n${withDetails}`, loggerPath)).toContainEqual(gatewayError);
});

it.each(['["PostgREST", "OpenAI"]', '["fm_tasks", "chat_completions"]'])("列挙値 %s の as const を必須にする", async array => {
  expect(await lint(logger.replace(`${array} as const`, array), loggerPath)).toContainEqual(gatewayError);
});

it.each([
  ["error?: ErrorFields", "error: ErrorFields"],
  ["error?: ErrorFields", "error?: unknown"],
  ['type ErrorFields = Partial<Record<typeof errorKeys[number] | "reason", unknown>>;', "type ErrorFields = object;"],
  ["logUpstreamStatus(", "logUpstreamStatus<ErrorFields>("],
  ["const errorKeys =", "let errorKeys ="],
  ['["code", "type"] as const', '["code", "type"]'],
  ["type ErrorFields =", "errorKeys = []; type ErrorFields ="],
  ["status, ...details);", "status);"],
])("4引数版で %s を %s に変えると拒否する", async (original, replacement) => {
  expect(await lint(withDetails.replace(original, replacement), loggerPath)).toContainEqual(gatewayError);
});

describe("OAuth ログの項目と出力", () => {
  it.each([
    ["entry: OauthRequestEntry", "entry: OauthRequestEntry, extra: string"],
    ["invalid_grant_reason?: string", "invalid_grant_reason?: unknown"],
    ["console.log(record);", "console.log(entry);"],
    ["console.log(record);", "console.log(record); console.log(record);"],
    ["console.log(record);", 'console.log(record.result + entry.result);'],
    ["const oauthErrors =", "let oauthErrors ="],
    ['["basic", "other"] as const', '["basic", "other"]'],
    ['["basic", "other"] as const', '["basic", externalValue] as const'],
    ['["basic", "other"] as const', '["basic", "other", "unlisted"] as const'],
  ])("%s の変更を拒否する", async (original, replacement) => {
    const code = withDetails.replace(original, replacement);
    expect(await lint(code, loggerPath)).toContainEqual(gatewayError);
  });

  it("列挙値の関数外での参照を拒否する", async () => {
    expect(await lint(withDetails + "\ninspect(oauthGrantReasons);", loggerPath)).toContainEqual(gatewayError);
  });

  it("上流ログと OAuth ログがともに不正ならそれぞれの本体を一度ずつ報告する", async () => {
    const code = withDetails.replace("status, ...details);", "details);").replace("console.log(record);", "console.log(entry);");
    const messages = (await lint(code, loggerPath))?.filter(message => message.ruleId === "felsmata/console-gateway");
    expect(messages).toHaveLength(2);
    const lines = code.split("\n");
    expect(messages?.map(message => lines[message.line - 1]?.[message.column - 1])).toEqual(["{", "{"]);
  });
});

it("影の検算ログに入力や例外を追加する変更を拒否する", async () => {
  const unsafe = withDetails.replace('event: "day_harness_shadow", checks', 'event: "day_harness_shadow", counts');
  expect(await lint(unsafe, loggerPath)).toContainEqual(gatewayError);
});
