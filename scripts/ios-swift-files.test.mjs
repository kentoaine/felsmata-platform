import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { iosSwiftFiles } from "./ios-swift-files.mjs";

test("アプリ、拡張とテストの機能別フォルダを探索し、生成物は除く", t => {
  const root = mkdtempSync(join(tmpdir(), "swift-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sources = [
    "apps/example/ios/App/Tasks/Editor/Field.swift",
    "apps/example/ios/Watch/Record.swift",
    "apps/example/ios/Share/Share.swift",
  ];
  const tests = ["apps/example/ios/AppTests/Tasks/FieldTests.swift", "apps/example/ios/AppTests/Support/Fixture.swift"];
  for (const name of [
    ...sources, ...tests,
    "apps/example/web/Ignored.swift", "apps/example/ios/App/Tasks/Asset.json",
    ...[".git", "node_modules", "mocks", "DerivedData", ".build"].map(folder => `apps/example/ios/${folder}/Sub/File.swift`),
  ]) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  const all = [...iosSwiftFiles({ root })];
  assert.deepEqual(all.map(file => file.name).sort(), [...sources, ...tests].sort());
  for (const { name, path } of all) assert.equal(path, join(root, name));
  const production = [...iosSwiftFiles({ root, includeTests: false })];
  assert.deepEqual(production.map(file => file.name).sort(), sources.sort());
});
