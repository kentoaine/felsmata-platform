import { expect, it } from "vitest";
import { isMaskedText, maskPersonalData } from "../../src/ai/personal-data";

it.each([
  "fixture+sample@example.invalid",
  "ｆｉｘ\u200bｔｕｒｅ ＠ ｅｘａｍｐｌｅ．ｉｎｖａｌｉｄ",
  "０５０ー００００ー００００",
  "+81 (0)3−0000−0000",
  "(000) 000-0000",
  "0120 00 0000",
  "0000000000000000",
  "００００ ００００ ００００ ００００",
  "〒 ０００−００００",
  "000-0000",
  "0000000",
  "https://example.invalid/page?p=0&v=2",
  "www.example.invalid/docs",
  "codex://threads/fixture",
])("対話の個人情報を周囲の文章を残して伏せる %#", part => {
  expect(maskPersonalData("手順１に " + part + " を含む")).toEqual({ text: "手順１に ＊＊＊ を含む", masked: true });
});

it("一文の中の複数の連絡先や URL を伏せ、同じ文にもう一度適用しても変えない", () => {
  const masked = maskPersonalData("０５０−００００−００００、fixture@example.invalid、https://example.invalid/。");
  expect(masked).toEqual({ text: "＊＊＊、＊＊＊、＊＊＊。", masked: true });
  expect(maskPersonalData(masked.text)).toEqual({ text: masked.text, masked: false });
});

it.each(["締切は２０２６－１２－２８ １０：００", "週２回の勉強会", "３案を比較", "10:00〜11:30", "実験のデータを整える"])(
  "本文と日付や時刻の表記を保つ %#", text => {
    expect(maskPersonalData(text)).toEqual({ text, masked: false });
  },
);

it.each([
  ["担当と資料を作る", "担当と資料を作る"],
  ["担当と資料を作る", "＊＊＊と資料を作る"],
  ["担当と資料を作る", "担当と資料を＊＊＊"],
  ["担当と資料を作る", "＊＊＊と＊＊＊を作る"],
  ["担当と担当と資料", "＊＊＊と資料"],
  ["あいういうう", "＊＊＊いう＊＊＊う"],
  ["＊＊＊の担当と話す", "＊＊＊の＊＊＊と話す"],
  ["例", "＊＊＊"],
  ["🌱🌱", "＊＊＊＊＊＊"],
])("元の文か、その一部分だけを伏せた文を受ける %#", (original, text) => {
  expect(isMaskedText(original, text)).toBe(true);
});

it.each([
  ["担当と資料を作る", "別の文を作る"],
  ["担当と資料を作る", "資料を作る"],
  ["担当と資料を作る", "＊＊＊資料を送る"],
  ["担当と資料を作る", "担当と＊＊＊資料を作る"],
  ["担当と資料を作る", "担当と資料を作る＊＊＊"],
  ["担当と資料を作る", "担当と***を作る"],
  ["担当と資料を作る", "＊＊＊と資料を作る。"],
  ["担当と資料を作る", ""],
  ["", "＊＊＊"],
  ["🌱", "＊＊＊＊＊＊"],
  ["あいう", "あい＊＊＊いう"],
  ["あ".repeat(120), "＊＊＊あ".repeat(40) + "い"],
])("書き換え、追記、削除、空の置き換えを拒む %#", (original, text) => {
  expect(isMaskedText(original, text)).toBe(false);
});
