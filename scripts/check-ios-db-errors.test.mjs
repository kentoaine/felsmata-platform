import assert from "node:assert/strict";
import test from "node:test";
import { findSilentWriteLines } from "./check-ios-db-errors.mjs";

test("try? による端末DBの書き込みを検出する", () => {
  const source = `try? database.save(x)
try? store.database.removeTranscript(id)
try? await store.database.delete(id)
try? store.database.eraseAll()`;
  assert.deepEqual(findSilentWriteLines(source), [1, 2, 3, 4]);
});

test("do 内の try と読み取りの try? は検出しない", () => {
  const source = `do { try database.save(x) }
let metrics = (try? database.metrics()) ?? []`;
  assert.deepEqual(findSilentWriteLines(source), []);
});

test("record と MemoryIndex 経由の書き込みは対象外とする", () => {
  const source = `try? database.record(event)
try? memory.remember(x)
try? memory.forget(id)
try? memory.reindex()`;
  assert.deepEqual(findSilentWriteLines(source), []);
});

test("コメントと文字列内の書き込みは検出しない", () => {
  const source = `// try? database.save(x)
/* try? store.database.eraseAll() */
let text = "try? database.delete(id)"
let raw = #"例は "try? database.save(x)" である。"#
let multiline = """
try? database.removeTranscript(id)
"""`;
  assert.deepEqual(findSilentWriteLines(source), []);
});

test("引用符が奇数個ある複数行文字列の直後でも書き込みを検出する", () => {
  const source = `let text = """
引用符は " の1つ。
"""
try? database.save(x)
let end = "終わり"`;
  assert.deepEqual(findSilentWriteLines(source), [4]);
});
