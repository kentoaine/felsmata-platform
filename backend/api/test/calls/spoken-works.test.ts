import { describe, expect, it } from "vitest";
import { confirmedOutline, confirmedProject, outlineAssumptions, type SpokenWork } from "../../src/calls/review/spoken-works";

const work = (changes: Partial<SpokenWork>): SpokenWork =>
  ({ taskId: null, title: "発表の準備", done: null, steps: [], project: null, lines: [], ...changes });
const none = { goal: "", actions: [] };

describe("通話で話した小さい一歩の裏取り", () => {
  it("本人の言葉にある終わりの形と手順を残す", () => {
    const lines = ["キャラクター: どうなったら終わり？", "本人: スライド10枚を先生に見せられたら終わり", "キャラクター: 最初の一歩は？", "本人: まず見出しだけ書くわ。そのあと図を集める"];
    const spoken = work({ done: "スライド10枚を先生に見せられる", steps: ["見出しだけ書く", "図を集める"], lines: [1, 3] });
    expect(confirmedOutline(spoken, lines, none)).toEqual({ outline: { done: spoken.done, steps: spoken.steps }, sure: true });
  });

  it("相手の案は、はっきり同意したときだけ残し、迷ったら確かでない印を付ける", () => {
    const asked = "キャラクター: 最初の一歩は、見出しを3つ書くでどう？";
    const spoken = work({ steps: ["見出しを3つ書く"], lines: [1] });
    expect(confirmedOutline(spoken, [asked, "本人: うん"], none)).toEqual({ outline: { done: null, steps: ["見出しを3つ書く"] }, sure: true });
    expect(confirmedOutline(spoken, [asked, "本人: うーん"], none)).toMatchObject({ sure: false });
    for (const reply of ["いや、違う", "ありがとう", "え、何？"]) expect(confirmedOutline(spoken, [asked, "本人: " + reply], none)).toBeUndefined();
  });

  it.each([
    ["話に無い手順", { steps: ["参考文献を3本探す"], lines: [0] }],
    ["話に無い数", { steps: ["見出しを5つ書く"], lines: [0] }],
    ["話に無い物", { steps: ["図を書く"], lines: [0] }],
    ["相手の行だけの根拠", { steps: ["見出しを書く"], lines: [1] }],
    ["日時の入った手順", { steps: ["明日10時に見出しを書く"], lines: [0] }],
    ["何も無い", { lines: [0] }],
  ])("%sは残さない", (_, changes) => {
    expect(confirmedOutline(work(changes), ["本人: 見出しを書くところからやる", "キャラクター: 見出しを書くんやね"], none)).toBeUndefined();
  });

  it("断った手順と済んだ手順は落とし、同じ発話のほかの手順は残す", () => {
    const lines = ["本人: 見出しを書いて、本文はやらない。図はもう集めた"];
    expect(confirmedOutline(work({ steps: ["見出しを書く", "本文をやる"], lines: [0] }), lines, none)?.outline.steps).toEqual(["見出しを書く"]);
  });

  it.each([
    "見出しを書くのは、ちょっと無理やわ", "見出しを書くのは、今日は、無理", "見出しを書く、いや、無理", "見出し、書くのは無理やわ", "見出しを書いて、図を集めるのは、ちょっと無理",
    "無理やわ、見出しを書くのは", "見出しを書こうと思ったけど、時間がなくて無理", "見出しを書くのは。無理",
  ])("断りが前の節にかかる「%s」を、手順への同意にしない", said => {
    expect(confirmedOutline(work({ steps: ["見出しを書く"], lines: [1] }), ["キャラクター: 最初の一歩は何にする？", "本人: " + said], none)).toBeUndefined();
  });

  it.each(["見出しは書く。本文は無理", "見出しを書くわ、図を集めるのは、無理", "見出しは書くけど、16時は無理", "本文は無理やけど、見出しなら書く", "見出しを書いて、本文やらない"])(
    "ほかの手順や時刻を断った「%s」では、引き受けた手順を残す", said => {
      expect(confirmedOutline(work({ steps: ["見出しを書く"], lines: [1] }), ["キャラクター: 最初の一歩は何にする？", "本人: " + said], none))
        .toEqual({ outline: { done: null, steps: ["見出しを書く"] }, sure: true });
    });

  it("いまの最初の行動と同じ一歩は、案にしない", () => {
    const lines = ["本人: まず見出しを書くわ"];
    const spoken = work({ steps: ["見出しを書く"], lines: [0] });
    expect(confirmedOutline(spoken, lines, { goal: "", actions: ["発表の見出しを書く", "図を集める"] })).toBeUndefined();
    expect(confirmedOutline(spoken, lines, { goal: "", actions: ["図を集める", "発表の見出しを書く"] })?.outline.steps).toEqual(["見出しを書く"]);
  });

  it("プロジェクトは、本人が言った名前か、すでに使っていて通話に出た名前だけを残す", () => {
    const lines = ["キャラクター: 学会の用件でええ？", "本人: うん、秋の展示のほうもある"];
    expect(confirmedProject(work({ project: "秋の展示" }), lines, [])).toBe("秋の展示");
    expect(confirmedProject(work({ project: "学会" }), lines, ["学会"])).toBe("学会");
    expect(confirmedProject(work({ project: "学会" }), lines, [])).toBeUndefined();
    expect(confirmedProject(work({ project: "研究室" }), lines, ["研究室"])).toBeUndefined();
  });

  it("分解に渡す前提は3件まで、それぞれ200字以内に収まる", () => {
    const long = (size: number) => "あ".repeat(size);
    const assumptions = outlineAssumptions({ done: long(100), steps: Array.from({ length: 5 }, () => long(40)) });
    expect(assumptions).toHaveLength(3);
    expect(assumptions.every(text => Array.from(text).length <= 200)).toBe(true);
    expect(outlineAssumptions({ done: null, steps: ["見出しを書く"] })).toEqual(["最初の一歩は「見出しを書く」"]);
  });
});
