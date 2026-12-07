import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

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
        selector: "CallExpression[callee.object.name='console']",
        message: "felsmata-api で console を呼ばないでください。想定外のエラーは internal_error を返し、error オブジェクトはログに出さない（トークンが混ざることがある）。console の呼び出しを消してください。",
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
