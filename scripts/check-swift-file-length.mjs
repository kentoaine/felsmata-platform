import { readFileSync } from "node:fs";
import { iosSwiftFiles } from "./ios-swift-files.mjs";

// One screen file past this is several views. Move a type into its own file.
// Test files share the limit so unrelated suites don't pile up in LogicTests.swift.
const LIMIT = 400;

const failures = [];
for (const { name, path } of iosSwiftFiles()) {
  const parts = name.split("/");
  const iosIndex = parts.indexOf("ios");
  const lines = (readFileSync(path, "utf8").match(/\n/g) ?? []).length;
  if (lines > LIMIT) {
    const advice = parts.slice(iosIndex + 1).some(part => part.endsWith("Tests"))
      ? "テストスイート（struct ...Tests）を同じテストディレクトリ内の専用ファイルに移し、トピックに合わせて TimelineTests.swift のように命名してください。追加したファイルが FELSMATA.xcodeproj の FELSMATATests ターゲットに入っているか確かめてください。"
      : "同じディレクトリに view の型を分けて、ファイルを分割してください。";
    failures.push(`${name} は ${lines} 行あります（上限 ${LIMIT}）。${advice}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
