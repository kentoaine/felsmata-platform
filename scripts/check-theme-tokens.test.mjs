import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-theme-tokens.mjs", import.meta.url));

function check(t, source, file = "A.swift") {
  const root = mkdtempSync(join(tmpdir(), "theme-tokens-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "apps", "x", "ios");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), source);
  const result = spawnSync(process.execPath, [script], {
    env: { CHECK_ROOT: root },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

const disabled = ".disabled(x)";
const opacity = ".opacity(x ? 0.4 : 1)";

for (const [description, source, line] of [
  ["同じ行で disabled が先", `${disabled}${opacity}`, 1],
  ["同じ行で opacity が先", `${opacity}${disabled}`, 1],
  ["ビューと同じ行に disabled", `Text("表示")${disabled}\n    ${opacity}`, 2],
  ["クロージャ内の同じ行に両方", `VStack { Text("表示")${disabled}${opacity} }`, 1],
  ["次の行に opacity", `${disabled}\n    ${opacity}`, 2],
  ["前の行に opacity", `${opacity}\n    ${disabled}`, 1],
  ["間に別の修飾子が1行", `${disabled}\n.padding()\n${opacity}`, 3],
  ["3行先に disabled", `${opacity}\n.padding()\n.border(.red)\n${disabled}`, 1],
  ["有効時が 1.0", `${disabled}\n.opacity(x ? 0.4 : 1.0)`, 2],
  ["逆向きの三項で有効時が 1", `${disabled}\n.opacity(x ? 1 : 0.4)`, 2],
  ["逆向きの三項で有効時が 1.0", `${disabled}\n.opacity(x ? 1.0 : 0.4)`, 2],
  ["opacity の引数が複数行", `${disabled}\n.opacity(\n    x ? 0.4 : 1\n)`, 2],
]) {
  test(`${description}なら薄さの直書きを検出する`, t => {
    const { status, stderr } = check(t, source);
    assert.equal(status, 1, stderr);
    assert.match(stderr, new RegExp(`^apps/x/ios/A\\.swift:${line} .*\\.dimmedWhenDisabled\\(`));
  });
}

for (const [description, source] of [
  ["色の opacity", `${disabled}\n.background(Theme.x.opacity(a ? 0.2 : 1))`],
  ["複数行の背景色の opacity", `${disabled}\n.background(\n    .red\n    ${opacity}\n)`],
  ["行コメント内の指定", `${disabled} // ${opacity}\n// Color(hex: 0xFFFFFF)`],
  ["コメント内にだけある disabled", `.padding() // ${disabled}\n${opacity}`],
  ["ブロックコメント内の指定", `/*\n${disabled}\n${opacity}\nColor(hex: 0xFFFFFF)\n*/`],
  ["入れ子のコメント内の指定", `/* /* 内側 */\n${disabled}${opacity}\n*/`],
  ["disabled のない opacity", ".opacity(x ? 0.38 : 1)"],
  ["4行離れた disabled", `${disabled}\n.padding()\n.bold()\n.italic()\n${opacity}`],
  ["別のビューの disabled", `${disabled}\nText("次")\n${opacity}`],
  ["表示を切り替える opacity", `${disabled}\n.opacity(x ? 0 : 1)`],
]) {
  test(`${description}は許す`, t => {
    const { status, stderr } = check(t, source);
    assert.equal(status, 0, stderr);
  });
}

test("Theme.swift では色と無効時の薄さを定義できる", t => {
  const { status, stderr } = check(t, `Color(hex: 0xFFFFFF)\n${disabled}\n${opacity}`, "Theme.swift");
  assert.equal(status, 0, stderr);
});

test("Theme.swift の外の Color(hex:) を検出する", t => {
  const { status, stderr } = check(t, "let color = Color(hex: 0xFFFFFF)");
  assert.equal(status, 1, stderr);
  assert.match(stderr, /^apps\/x\/ios\/A\.swift:1 .*Color\(hex:\)/);
});
