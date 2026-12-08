import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const consoleMember = "MemberExpression[object.name='console']";
const consoleMessage = "上流の HTTP 失敗は logUpstreamStatus で記録し、エラー・本文・認証情報を出力しないでください。";
const loggerBody = "Program > ExportNamedDeclaration > FunctionDeclaration[id.name='logUpstreamStatus'] > BlockStatement";
const upstreamStatusCall = [
  loggerBody,
  "ExpressionStatement",
  "CallExpression[callee.object.name='console'][callee.computed=false][callee.property.name='error']" +
    "[arguments.0.name='service'][arguments.1.name='resource'][arguments.2.name='status']" +
    ":matches([arguments.length=3], [arguments.length=4][arguments.3.type='SpreadElement'][arguments.3.argument.name='details'])",
].join(" > ");
const upstreamStatusLog = `${upstreamStatusCall} > MemberExpression.callee`;
const detailsDefinition = [
  loggerBody,
  "VariableDeclaration[kind='const']",
  "VariableDeclarator[init.type='ConditionalExpression'][init.consequent.type='ArrayExpression']" +
    "[init.consequent.elements.length=1][init.consequent.elements.0.type='Identifier'][init.consequent.elements.0.name='identifiers']" +
    "[init.alternate.type='ArrayExpression'][init.alternate.elements.length=0]",
  "Identifier.id",
].join(" > ");

export default defineConfig(
  globalIgnores([".wrangler/**", "coverage/**", "dist/**"]),
  {
    rules: {
      "no-restricted-syntax": ["error", {
        selector: consoleMember,
        message: consoleMessage,
      }],
    },
  },
  {
    files: ["{src,test}/**/*.ts", "vitest.config.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["src/upstream-log.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: `${consoleMember}:not(${upstreamStatusLog})`,
        message: consoleMessage,
      }, {
        selector: `Identifier[name='details']:not(${detailsDefinition}):not(${upstreamStatusCall} > SpreadElement > Identifier.argument)`,
        message: "details は logUpstreamStatus 直下の const で検査済みの identifiers から作り、ログの第4引数にだけ渡してください。",
      }],
    },
  },
  {
    files: ["src/placement-log.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "CallExpression[callee.object.name='console']:not([callee.computed=false][callee.property.name='warn'][arguments.length=1][arguments.0.name='event'])",
        message: "配置の失敗ログには型で制限した event を1つだけ渡してください。",
      }],
    },
  },
);
