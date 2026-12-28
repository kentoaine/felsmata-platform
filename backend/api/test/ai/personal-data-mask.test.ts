import { expect, it } from "vitest";
import { containsPersonalData, isMaskedText, maskDisplayName, maskPersonalData } from "../../src/ai/personal-data";

it.each(["の", "K", "　の ", "の\u200b", "🌱", "👩‍💻", "㌔"])("呼び名が1文字なら同じ文字を本文に残す %#", name => {
  const text = "Kの資料の表紙に🌱と👩‍💻と㌔を使う";
  expect(maskDisplayName(text, name)).toBe(text);
});

it("2文字以上の呼び名は間に空白があっても伏せる", () => {
  expect(maskDisplayName("図 版の資料を直す", "図版")).toBe("[伏字]の資料を直す");
});

it.each(["先生", "教授", "准教授", "助教", "講師", "部長", "課長", "社長", "係長", "先輩", "店長"])(
  "敬称の付いた宛先は氏名だけを伏せる %#", title => {
    const text = "架空" + title + "に図を返す";
    expect(containsPersonalData(text)).toBe(true);
    expect(maskPersonalData(text)).toEqual({ text: "＊＊＊" + title + "に図を返す", masked: true });
  },
);

it.each([
  "Ficta Exemplar", "Ｆｉｃｔａ　Ｅｘｅｍｐｌａｒ", "Ficta D. Exemplar", "Ficta・Exemplar",
  "Ficta Exempla Testans", "FICTA EXEMPLAR", "ficta exemplar",
])(
  "敬称がなくても英字の氏名を伏せる %#", name => {
    const text = name + " に図を渡す";
    expect(containsPersonalData(text)).toBe(true);
    expect(maskPersonalData(text)).toEqual({ text: "＊＊＊ に図を渡す", masked: true });
  },
);

it("初回の回答では宛先を示す助詞がない氏名も伏せ、二重に伏せない", () => {
  const first = maskPersonalData("架空先輩と Ficta Exemplar の原稿を確認する");
  expect(first).toEqual({ text: "＊＊＊先輩と ＊＊＊ の原稿を確認する", masked: true });
  expect(maskPersonalData(first.text)).toEqual({ text: first.text, masked: false });
});

it.each(["准教授に確認する", "担当教授に図を返す", "営業部長に報告する", "Google Docs で図を直す", "Apple Watch の設定を確かめる"])(
  "役割だけの宛先と道具の名前は残す %#", text => {
    expect(containsPersonalData(text)).toBe(false);
    expect(maskPersonalData(text)).toEqual({ text, masked: false });
  },
);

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
