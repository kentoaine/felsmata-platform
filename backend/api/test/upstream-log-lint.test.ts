import { dirname } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: dirname(import.meta.dirname) });
const loggerPath = "src/upstream-log.ts";
const logger = `
export function logUpstreamStatus(service: "PostgREST", resource: "fm_tasks", status: number): void {
  console.error(service, resource, status);
}
`;

async function lint(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages;
}

describe("上流の HTTP 失敗を記録する console.error の例外", () => {
  it("専用ファイルの logUpstreamStatus で列挙値とステータスを記録できる", async () => {
    expect(await lint(logger, loggerPath)).toEqual([]);
  });

  it("検査済みの details だけを追加できる", async () => {
    const withDetails = logger.replace("console.error(service, resource, status);",
      "const details = [{ code: 'model_not_found' }]; console.error(service, resource, status, ...details);");
    expect(await lint(withDetails, loggerPath)).toEqual([]);
    expect(await lint(withDetails.replaceAll("details", "body"), loggerPath))
      .toEqual([expect.objectContaining({ ruleId: "no-restricted-syntax" })]);
  });

  it.each([
    `export function other(token: string, status: number): void {
      const source = token;
      console.error(source, status);
    }`,
    logger.replace("logUpstreamStatus", "other"),
  ])("同じファイルでも別関数でのログは拒否する (%#)", async (other) => {
    expect(await lint(logger + other, loggerPath)).toEqual([expect.objectContaining({ ruleId: "no-restricted-syntax" })]);
  });

  it("許可した関数でも列挙値以外の式を出力する呼び出しは拒否する", async () => {
    const withPath = logger.replace("console.error(service, resource, status)", 'console.error(service, resource + "/path", status)');
    expect(await lint(withPath, loggerPath)).toEqual([expect.objectContaining({ ruleId: "no-restricted-syntax" })]);
  });

  it.each(["src/http.ts", "src/db.ts"])("%s では同じ名前の関数でもログを拒否する", async (filePath) => {
    expect(await lint(logger, filePath)).toEqual([expect.objectContaining({ ruleId: "no-restricted-syntax" })]);
  });
});
