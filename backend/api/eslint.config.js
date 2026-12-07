import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const consoleCall = "CallExpression[callee.object.name='console']";
const consoleMessage = "上流の HTTP 失敗は logUpstreamStatus で記録し、エラー・本文・認証情報を出力しないでください。";

export default defineConfig(
  globalIgnores([".wrangler/**", "coverage/**", "dist/**"]),
  {
    files: ["{src,test}/**/*.ts", "vitest.config.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-restricted-syntax": ["error", {
        selector: consoleCall,
        message: consoleMessage,
      }],
    },
  },
  {
    files: ["src/http.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: `${consoleCall}:not([callee.property.name='error'][arguments.0.name='source'][arguments.1.name='status'][arguments.length=2])`,
        message: consoleMessage,
      }],
    },
  },
);
