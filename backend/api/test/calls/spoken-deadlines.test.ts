import { localIso } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { deadlineReplies, spokenDeadlines } from "../../src/calls/review/spoken-deadlines";

const works = ["有機化学レポートの考察", "英語レポート", "メールの返信"].map((name, index) => ({ key: String(index), name }));

function read(...lines: string[]) {
  const replies = deadlineReplies(lines, works);
  const due = spokenDeadlines(replies, works, "2026-12-10", "Asia/Tokyo");
  return Object.fromEntries(works.flatMap(work => {
    const at = due(work);
    return at === undefined ? [] : [[work.name, localIso(at, "Asia/Tokyo").slice(5, 16)]];
  }));
}

describe("通話で言った締切", () => {
  it.each<[string, string]>([
    ["来週の金曜", "12-18T23:59"], ["金曜まで", "12-11T23:59"], ["月末", "12-31T23:59"], ["来月末やで", "01-31T23:59"],
    ["来月の5日", "01-05T23:59"], ["あさっての17時", "12-12T17:00"], ["うん、来週の金曜", "12-18T23:59"],
    ["えっと、来週の金曜の17時まで", "12-18T17:00"], ["20日", "12-20T23:59"], ["12月25日です", "12-25T23:59"],
    ["金曜、いや、土曜", "12-12T23:59"],
  ])("締切を聞かれた返事「%s」を聞かれた作業に付ける", (reply, due) => {
    expect(read("キャラクター: メールの返信、締切はいつ？", `本人: ${reply}`)).toEqual({ メールの返信: due });
  });

  it.each(["たぶん来週の金曜", "金曜か土曜", "来週くらい", "まだ決まってない", "締切は無い", "ない", "明日から始める", "金曜はバイト", "来週の金曜？", "夜かな"])(
    "決まっていない締切や別の話は残さない %s", reply => {
      expect(read("キャラクター: メールの返信、締切はいつ？", `本人: ${reply}`)).toEqual({});
    });

  it("前の話の作業について締切を聞いた返事も、その作業に付ける", () => {
    expect(read("キャラクター: 16時からメールの返信でどう？", "本人: うん", "キャラクター: 締切はいつ？", "本人: 来週の月曜")).toEqual({ メールの返信: "12-14T23:59" });
  });

  it("題名の一部で呼んだ作業の締切を結び付け、似た題名と取り違えない", () => {
    expect(read("本人: 英語レポートは来週の金曜まで")).toEqual({ 英語レポート: "12-18T23:59" });
    expect(read("本人: 有機化学は月末締切")).toEqual({ 有機化学レポートの考察: "12-31T23:59" });
    expect(read("キャラクター: 締切があるのは？", "本人: 英語レポートが金曜まで、メールは明日まで")).toEqual({ 英語レポート: "12-11T23:59", メールの返信: "12-11T23:59" });
  });

  it("AI だけが言った締切や、名前の無い締切を作らない", () => {
    expect(read("キャラクター: メールの返信は金曜までやな。", "本人: うん")).toEqual({});
    expect(read("キャラクター: メールの返信、締切は金曜か土曜？", "本人: うん")).toEqual({});
    expect(read("本人: 家賃は明日まで")).toEqual({});
    expect(read("キャラクター: 今日はどうする？", "本人: 明日までにやらな")).toEqual({});
  });

  it("AI が日付を言って確かめた締切に同意したときだけ残す", () => {
    expect(read("キャラクター: メールの返信の締切は金曜でええ？", "本人: うん")).toEqual({ メールの返信: "12-11T23:59" });
    expect(read("キャラクター: メールの返信の締切は金曜でええ？", "本人: いや、来週の月曜")).toEqual({ メールの返信: "12-14T23:59" });
    expect(read("キャラクター: メールの返信の締切は金曜でええ？", "本人: うーん")).toEqual({});
    expect(read("キャラクター: メールの返信の締切は金曜でええ？", "本人: うん", "本人: あ、違う")).toEqual({});
  });
});
