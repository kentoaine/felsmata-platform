import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import consoleGateway from "./eslint-rules/console-gateway.js";

export default defineConfig(
  globalIgnores([".wrangler/**", "coverage/**", "dist/**"]),
  {
    linterOptions: { noInlineConfig: true },
    plugins: { felsmata: { rules: { "console-gateway": consoleGateway } } },
    rules: {
      "felsmata/console-gateway": "error",
      "no-restricted-syntax": ["error", {
        selector: "Property[key.name='redirect'][value.value='error']",
        message: "Cloudflare Workers の fetch は redirect: \"error\" を受け付けず TypeError になります。\"manual\" を使い、3xx は失敗として扱ってください。",
      }],
    },
  },
  {
    files: ["**/*.{jsx,ts,mts,cts,tsx}"],
    languageOptions: { parser: tseslint.parser },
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
    files: ["src/!(index).ts", "src/!(routes)/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          regex: "(^|/)routes(/|$)",
          message: "HTTP ルートは index.ts で組み立てます。共有する処理は機能別のモジュールに置いてください。",
        }],
      }],
    },
  },
);
