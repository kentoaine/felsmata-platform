import { describe, expect, it } from "vitest";
import { ownWords } from "../../src/calls/review/own-words";

const lines = [
  "キャラクター: 青木先生のゼミで会計係をしとるんやったね。午後は展示会の打ち合わせがあるけど、パネルはどう？",
  "本人: パネルの写真を選ぶのに時間がかかっとる。図書館のほうが集中できるし、朝は苦手なんよ",
];

describe("本人が話したことだけを残す", () => {
  it.each(["パネルの写真を選ぶのに時間がかかっている", "図書館のほうが集中できる", "朝は苦手", "図書館だと集中しやすい。", "たくさんのパネルの写真を選ぶ", "パネルの写真を選ぶんだと書くんだ"])("本人の話の言い換えは残す %s", text => {
    expect(ownWords(lines, []).backed(text)).toBe(true);
  });

  it.each(["会計係をしている", "青木先生のゼミに入っている", "午後に展示会がある", "展示会のパネルの写真を選ぶ", "会計係なのでパネルの写真を選ぶ", "山本さんとパネルの写真を選ぶ", "大学院を目指している"])(
    "AI だけが言った背景や、話に無いことは残さない %s", text => {
      expect(ownWords(lines, []).backed(text)).toBe(false);
    });

  it("要約は、裏の取れた文だけにする", () => {
    expect(ownWords(lines, []).summary("パネルの写真を選ぶのに時間がかかっている。会計係の仕事もある。朝は苦手。")).toBe("パネルの写真を選ぶのに時間がかかっている。朝は苦手。");
    expect(ownWords(lines, []).summary("会計係をしている。")).toBe("");
  });

  it("ひらがなだけの予定の題名と、呼び名も見分ける", () => {
    const spoken = ["キャラクター: さくらまつりの前に、みどりさんへ連絡するんやったね？", "本人: うん、連絡の文面を書く"];
    expect(ownWords(spoken, []).backed("連絡の文面を書く")).toBe(true);
    expect(ownWords(spoken, []).backed("さくらまつりの連絡の文面を書く")).toBe(false);
    expect(ownWords(spoken, []).backed("みどりさんへの連絡の文面を書く")).toBe(false);
  });

  it("相づちだけでは、AI が言った背景を本人の話にしない", () => {
    expect(ownWords(["キャラクター: 会計係をしとるんやったね？", "本人: うん"], []).backed("会計係をしている")).toBe(false);
  });

  it("既存の作業の題名は使え、話し手の分からない記録と AI の発話が無い記録はそのまま通す", () => {
    expect(ownWords(["キャラクター: 展示会のパネルはどう？", "本人: 写真を選んどる"], ["展示会のパネル"]).backed("展示会のパネルの写真を選んでいる")).toBe(true);
    for (const record of [["パネルの話をした"], ["本人: パネルの話"], [""]]) expect(ownWords(record, []).summary("研究室の用件がある。")).toBe("研究室の用件がある。");
  });

  it("言い換えた理由は、AI だけの語が無いかだけを見る", () => {
    const spoken = ["キャラクター: 展示会の準備は、何があって進まんかった？", "本人: 材料がまだ届かなかった"];
    expect(ownWords(spoken, []).borrowed("材料の到着待ち")).toBe(false);
    expect(ownWords(spoken, []).borrowed("展示会の材料の到着待ち")).toBe(true);
  });
});
