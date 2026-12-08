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
);
