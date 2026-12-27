import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { ESLint } from "eslint";
import { globalIgnores } from "eslint/config";
import { expect, it } from "vitest";
import config from "../eslint.config.js";
import consoleGateway from "../eslint-rules/console-gateway.js";

const ruleId = "felsmata/console-gateway";
const fix = consoleGateway.meta.messages.gateway;
const allowedIgnores = [".wrangler/**", "coverage/**", "dist/**"];
const apiRoot = join(import.meta.dirname, "..");
const configLocationFix = "ESLint の設定は backend/api/eslint.config.js の1つにまとめてください。ディレクトリ別の lint 設定は追加できません。";

function checkConfigFiles(root, directory = root) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || allowedIgnores.includes(`${relative(root, path)}/**`)) continue;
      checkConfigFiles(root, path);
    } else if (/^eslint\.config\.[cm]?[jt]s$/.test(entry.name) || entry.name.startsWith(".eslintrc")) {
      expect(relative(root, path), configLocationFix).toBe("eslint.config.js");
    }
  }
}

// console の許可条件はルール本体で管理し、ファイル別設定やインライン指定で広げない。
function checkConsoleConfig(entries) {
  const globalEntries = entries.filter(({ files, ignores }) => !files && !ignores);
  expect(globalEntries.some(({ rules }) => rules?.[ruleId] !== undefined), fix).toBe(true);
  expect(globalEntries.some(({ linterOptions }) => linterOptions?.noInlineConfig === true), fix).toBe(true);

  for (const { files, ignores, rules, linterOptions } of entries) {
    for (const pattern of ignores ?? []) {
      expect(allowedIgnores, fix).toContain(pattern);
    }
    expect(linterOptions?.noInlineConfig, fix).not.toBe(false);
    const setting = rules?.[ruleId];
    if (setting !== undefined) {
      expect(files ?? ignores, fix).toBeUndefined();
      expect(["error", 2], fix).toContain(Array.isArray(setting) ? setting[0] : setting);
    }
    if (files || ignores) {
      expect(JSON.stringify(rules?.["no-restricted-syntax"] ?? []), fix).not.toContain("console");
    }
  }
}

it("API 全体でログの経路を固定する", () => {
  checkConsoleConfig(config);
});

it("API の ESLint 設定をルートの1ファイルに限定する", () => {
  checkConfigFiles(apiRoot);
});

it("HTTP の組み立て以外でルートに依存すると lint が失敗する", async () => {
  const eslint = new ESLint({ cwd: apiRoot });
  for (const [filePath, dependency, blocked] of [
    ["src/index.ts", "./routes/tasks", false],
    ["src/routes/calls.ts", "./capture", false],
    ["src/planning/today.ts", "../tasks/task-data", false],
    ["src/profile-data.ts", "./routes/profile", true],
    ["src/memory/ingestion.ts", "../routes/calls", true],
    ["src/calls/review/items.ts", "../../routes/calls", true],
  ]) {
    const [result] = await eslint.lintText(`import "${dependency}";`, { filePath });
    expect(result.fatalErrorCount, filePath).toBe(0);
    const violations = result.messages.filter(message => message.ruleId === "no-restricted-imports");
    expect(violations, filePath).toHaveLength(blocked ? 1 : 0);
  }
}, 60_000);

it.each([
  "src/eslint.config.js",
  "src/dist/eslint.config.js",
  "src/coverage/eslint.config.js",
  "src/.wrangler/eslint.config.js",
  "test/nested/eslint.config.mts",
  "eslint.config.cjs",
  ".eslintrc",
  "src/.eslintrc.json",
])(
  "追加の ESLint 設定 %s を拒否する",
  (extraConfig) => {
    const root = mkdtempSync(join(tmpdir(), "eslint-config-test-"));
    try {
      writeFileSync(join(root, "eslint.config.js"), "");
      const path = join(root, extraConfig);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
      expect(() => checkConfigFiles(root)).toThrow(configLocationFix);
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);

it("PR #12 の placement-log.ts 用の console 例外を拒否する", () => {
  const placementOverride = {
    files: ["src/placement-log.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "CallExpression[callee.object.name='console']:not([callee.computed=false][callee.property.name='warn'][arguments.length=1][arguments.0.name='event'])",
        message: "配置の失敗ログには型で制限した event を1つだけ渡してください。",
      }],
    },
  };
  expect(() => checkConsoleConfig([...config, placementOverride])).toThrow(fix);
});

it.each([
  globalIgnores([...allowedIgnores, "src/foo-log.ts"]),
  { ignores: ["src/foo-log.ts"] },
])("API ファイルを lint の対象から外す ignores を拒否する (%#)", (override) => {
  expect(() => checkConsoleConfig([...config, override])).toThrow(fix);
});

it.each([
  { rules: { [ruleId]: "off" } },
  { rules: { [ruleId]: [0] } },
  { files: ["src/http.ts"], rules: { [ruleId]: "error" } },
  { files: ["test/**/*.ts"], linterOptions: { noInlineConfig: false } },
])("ログ制限の無効化やファイル別の再設定を拒否する (%#)", (override) => {
  expect(() => checkConsoleConfig([...config, override])).toThrow(fix);
});
