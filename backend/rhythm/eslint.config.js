import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const projectFiles = ["{src,test}/**/*.ts"];
const existingFilesWithFindings = [
  "src/{adjustments,deadlines,model,openai,overload,plan,protection,sleep,slots,time}.ts",
  "test/{deadlines,life-defense,model,mvp,openai,plan-adjustments,plan,sleep-planning,wake-overrides}.test.ts",
];
const rulesWithExistingFindings = new Set([
  "@typescript-eslint/no-base-to-string",
  "@typescript-eslint/no-confusing-void-expression",
  "@typescript-eslint/no-non-null-assertion",
  "@typescript-eslint/no-unnecessary-type-assertion",
  "@typescript-eslint/no-unsafe-argument",
  "@typescript-eslint/no-unsafe-assignment",
  "@typescript-eslint/no-unsafe-member-access",
  "@typescript-eslint/no-unused-vars",
  "@typescript-eslint/require-await",
  "@typescript-eslint/restrict-plus-operands",
  "@typescript-eslint/restrict-template-expressions",
]);

const existingCode = tseslint.configs.strictTypeChecked.map(({ rules, ...config }) => ({
  ...config,
  rules: Object.fromEntries(Object.entries(rules ?? {}).filter(([id]) => !rulesWithExistingFindings.has(id))),
}));

export default defineConfig(
  globalIgnores(["coverage/**", "dist/**"]),
  {
    files: projectFiles,
    extends: existingCode,
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  { files: projectFiles, ignores: existingFilesWithFindings, extends: [tseslint.configs.strictTypeChecked] },
);
