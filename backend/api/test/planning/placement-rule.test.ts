import { describe, expect, it } from "vitest";
import { z } from "zod";
import { localPlacements, placementProposal } from "../../src/planning/placement-rule";

const weekly = { kind: "weekly", weekdays: [2], startMinute: 540, endMinute: 600, minutes: null } as const;
const before = { kind: "before", weekdays: null, startMinute: null, endMinute: null, minutes: 30 } as const;
function extract(line: string, patch: object = {}) {
  const proposal = placementProposal.parse({ sourceLine: 0, ...before, ...patch });
  return localPlacements("call", [proposal], line.split("\n")).map((item) => item.detail.placementRule);
}

describe("予定と曜日で作業を避ける規則の根拠", () => {
  it("抽出には全欄を要求し、予定の題名や種類や場所を受け取る欄がない", () => {
    expect(z.toJSONSchema(placementProposal)).toMatchObject({
      additionalProperties: false, required: ["sourceLine", "kind", "weekdays", "startMinute", "endMinute", "minutes"],
    });
    for (const patch of [{ location: "架空" }, { event: "架空" }, { minutes: 10.5 }, { kind: "at" }, { sourceLine: 0.1 }]) {
      expect(placementProposal.safeParse({ sourceLine: 0, ...before, ...patch }).success).toBe(false);
    }
  });

  it("曜と時刻は発言に合わせる。全角、日またぎ、平日、午前を含む", () => {
    expect(extract("本人: 月曜の９時から１０時までは作業できない", weekly)).toEqual([weekly]);
    const late = { ...weekly, weekdays: [2, 3, 4, 5, 6], startMinute: 1350, endMinute: 60 };
    expect(extract("本人: 平日の22時半から翌1時までタスクは無理", late)).toEqual([late]);
    const morning = { ...before, startMinute: 0, endMinute: 720, weekdays: [1, 7], minutes: 10 };
    expect(extract("本人: 土日の午前の授業の10分前は作業無理", morning)).toEqual([morning]);
    const after = { ...before, kind: "after", minutes: 90 };
    expect(extract("本人: 予定の後の90分は作業を入れない", after)).toEqual([after]);
  });

  it("「置かないで」は確かな依頼、「無理かな」は未確定として区別する", () => {
    expect(extract("本人: 予定の前30分は作業を置かないで")).toEqual([before]);
    expect(extract("本人: 毎週月曜日の9時から10時はタスクを置かないでください", weekly)).toEqual([weekly]);
    expect(extract("本人: 予定の30分前は作業が無理かな")).toEqual([]);
    expect(extract("本人: 予定の30分前は作業できないかな。")).toEqual([]);
  });

  it("分数の幅や小数、条件つきの断り、直後の訂正は規則にしない", () => {
    for (const line of [
      "予定の前10〜30分は作業が無理", "予定の前は20か30分空けて作業を避けて", "予定の0.30分前は無理",
      "予定の30分前は作業が無理なときもある", "予定の30分前は無理だと思っていたけどできる",
      "予定の30分前は作業が無理\n本人: やっぱりその時間は大丈夫", "予定の30分前は無理\n本人: 今のは明日だけ",
      "予定の30分前は無理\n本人: やっぱり作業できる", "予定の30分前は無理\n本人: やっぱり予定の後30分がいい",
    ]) expect(extract("本人: " + line)).toEqual([]);
  });

  it("朝の講義の前に何分空けるか本人に聞いたとき、本人が答えた分数だけを許す", () => {
    const rule = { ...before, startMinute: 240, endMinute: 720 };
    const question = "本人: 朝の講義直前にタスクは無理\nキャラクター: 何分空ける？";
    expect(extract(question + "\n本人: 30分でお願い。", rule)).toEqual([rule]);
    for (const answer of ["", "わからない", "10分", "今日だけ30分", "30分かな"]) {
      expect(extract(question + "\n本人: " + answer, rule)).toEqual([]);
    }
  });

  it("同じ条件で分数を言い直したら最後の1件だけを返す", () => {
    const candidates = [0, 1].map((sourceLine) => placementProposal.parse({ ...before, sourceLine, minutes: sourceLine ? 45 : 30 }));
    const rows = localPlacements("call", candidates.reverse(), ["本人: 予定の30分前は無理", "本人: 予定の45分前は無理"]);
    expect(rows.map((item) => item.detail)).toEqual([{ placementRule: { ...before, minutes: 45 } }]);
  });

  it("範囲外の分、曜日、時刻、分数のない案や時間帯の補完を捨てる", () => {
    for (const minutes of [0, 9, 91, 120]) expect(extract("本人: 予定の" + String(minutes) + "分前は無理", { minutes })).toEqual([]);
    for (const patch of [{ minutes: null }, { minutes: 60 }, { kind: "after" }, { weekdays: [] }, { weekdays: [2] },
      { weekdays: [0] }, { weekdays: [8] }, { startMinute: 0 }, { startMinute: 0, endMinute: 720 }, { sourceLine: -1 }]) {
      expect(extract("本人: 予定の前30分は無理", patch)).toEqual([]);
    }
    for (const patch of [{ startMinute: -1 }, { endMinute: 1440 }, { endMinute: 540 }, { weekdays: null }, { weekdays: [2, 2] },
      { weekdays: [3] }, { endMinute: null }, { minutes: 25 }]) {
      expect(extract("本人: 月曜の9時から10時までは作業できない", { ...weekly, ...patch })).toEqual([]);
    }
    expect(extract("本人: 来週月曜の9時から10時までは作業できない", weekly)).toEqual([]);
    expect(extract("本人: 月曜から水曜の9時から10時までは作業できない", { ...weekly, weekdays: [2, 4] })).toEqual([]);
  });

  it("一度の拒否、仮定、撤回、体調、電話、本人以外の案や条件が消えた案は規則にならない", () => {
    const line = "予定の30分前は無理";
    for (const text of [
      "今日は" + line, "明日だけ" + line, "今週は" + line, "今回の" + line, "その日は" + line, "今は無理",
      "今回は見送る", "予定の前は無理", "予定の30分前は難しい", line + "かも", line + "？", line + "ではない",
      "予定の前に30分だけやるのは無理", "予定の30分前は入れない", "月水金の" + line, "十時の" + line, line + "\n本人: 今のは取り消し", line + "\n本人: 今日だけだよ",
      "薬のため" + line, "体調次第で" + line, "病気で" + line, "頭痛で" + line, "電話は" + line,
      "午後の" + line, "金曜の" + line, "平日の" + line, "朝の" + line, "夜の" + line, "祝日の" + line,
    ]) expect(extract("本人: " + text)).toEqual([]);
    expect(extract("キャラクター: " + line + "\n本人: うん")).toEqual([]);
  });
});
