import { localIso } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import type { CallOffer } from "../../src/calls/call-offers";
import { candidateDecisions } from "../../src/calls/review/candidate-decisions";
import { deadlineReplies, spokenDeadlines } from "../../src/calls/review/spoken-deadlines";
import { spokenStarts } from "../../src/calls/review/spoken-starts";
import { confirmedOutline } from "../../src/calls/review/spoken-works";

/** 架空の場面で走らせた模擬会話の書き起こし。合意、採否、締切を 1 本ずつ通しで確かめる。 */
const timeZone = "Asia/Tokyo";
const invitation = { id: "5b0c2c7e-1f0a-4a55-8a55-3d1f6a1c2b01", title: "企画展の案内状" };
const notice = { key: "notice", name: "案内の掲示" };
const venue = { key: "venue", name: "会場の予約" };

const offer = (clock: string, minutes: number): CallOffer => ({
  id: "offer-" + clock, taskId: invitation.id, title: "宛名を整える", startAt: "2027-01-12T" + clock + ":00+09:00", minutes,
  spoken: String(Number(clock.slice(0, 2))) + "時" + String(Number(clock.slice(3))) + "分から" + String(minutes) + "分", source: "tool",
});

function starts(lines: string[], offers: CallOffer[], startedAt: string) {
  return spokenStarts(lines, offers, { startedAt: Date.parse(startedAt), timeZone, tasks: [invitation, { id: venue.key, title: venue.name }] })
    .map(({ offer: { startAt }, taskId, verdict }) => [startAt.slice(11, 16), taskId, verdict]);
}

describe("模擬会話の書き起こし", () => {
  it("声かけ: ためらいながらの「やってみます」を合意にし、締めの問いへの返事で消さない", () => {
    const lines = [
      "キャラクター: 「宛名を整える」は9時からの予定やったね。もう始めとる？",
      "本人: いや、まだ始めてないです。なんか、無理って感じで。",
      "キャラクター: 量が多い、何から手をつけるか分からん、いま時間がない、どれが近い？",
      "本人: 量が多いんです。宛名、全部で何十枚もあって、見るだけでうんざりして。",
      "キャラクター: 企画展の案内状を送るために、家で宛名を9時5分から15分だけ整えるのはどうやろ？",
      "本人: 十五分だけなら、まあ、やってみます。とりあえず最初の数枚だけでもいいですか?",
      "キャラクター: うん、最初の数枚だけでええよ。決めたことは通話後の確認画面で見られるけん、ほかに手伝えることはある？",
      "本人: いえ、大丈夫です。じゃあ今から十五分、最初の数枚だけやってみます。ありがとうございました。",
      "キャラクター: またね。",
    ];
    const offers = [offer("09:05", 15), offer("09:35", 15), offer("10:05", 15)];
    expect(starts(lines, offers, "2027-01-12T09:05:00+09:00")).toEqual([["09:05", invitation.id, "agreed"]]);
  });

  it.each(["うん、それでいいよ。8時30分から20分ね。", "うん"])("朝: 案への「%s」を合意にし、「後回し」と言った候補は採用にも見送りにもしない", reply => {
    const lines = [
      "キャラクター: 未確認の候補が1件あるよ。カレンダーに載っとらん予定、ある？",
      "本人: いや、カレンダーにない予定はないよ。その候補は後回しでいいかな。",
      "キャラクター: 一番近い締切は、企画展の案内状で今日19時やよ。出展者に案内を送るため、宛名を整える作業を8時30分から20分、自宅で始めよか？",
      "本人: " + reply,
      "キャラクター: 決めたことは通話後の確認画面で確かめられるよ。他に手伝えることはある？",
      "本人: ありがとう、じゃあね。",
      "キャラクター: またね。",
    ];
    expect(starts(lines, [offer("08:30", 20)], "2027-01-12T08:30:00+09:00")).toEqual([["08:30", invitation.id, "agreed"]]);
    expect(candidateDecisions(lines, [venue], [{ key: invitation.id, name: invitation.title }]).size).toBe(0);
  });

  it.each(["", "企画展の", "読書会の"])("候補の確認: 引き受けた候補の締切と終わりの形を残し、担当でない候補だけを見送る（題名の前に「%s」）", project => {
    const works = [{ ...notice, name: (project === "企画展の" ? project : "") + notice.name }, { ...venue, name: (project === "読書会の" ? project : "") + venue.name }];
    const lines = [
      "キャラクター: 2件のプロジェクトから、候補が2件あるよ。「企画展」の「案内の掲示」は自分の用件で合うとる？",
      "本人: うん、それそれ。企画展の案内を掲示板に出す件、明日の正午が締切なんだ。",
      "キャラクター: 案内の掲示は、どんな状態になったら終わりなん？",
      "本人: 掲示板に案内を出したら終わりだよ。それで完了。",
      "キャラクター: 「読書会」の「会場の予約」も、自分の用件で合うとる？",
      "本人: いや、読書会の会場予約は自分の担当じゃないんだ。それは違うよ。",
      "キャラクター: 候補はここまでやよ。ほかに抱えとるもんは？",
      "本人: いや、ほかにはないよ。その企画展の件だけ。",
      "キャラクター: 決めたことは通話後の確認画面で見られるよ。ほかに何か手伝えることある？",
      "本人: うん、企画展の掲示の件だけ登録されたってことね。ありがとう、じゃあね。",
      "キャラクター: またね。",
    ];
    expect([...candidateDecisions(lines, works)]).toEqual([["notice", "adopt"], ["venue", "drop"]]);
    const { replies, noDeadline } = deadlineReplies(lines, works);
    const dueOf = spokenDeadlines(replies, works, "2027-01-12", timeZone);
    expect(works.map(work => dueOf(work)).map(due => due && localIso(due, timeZone))).toEqual(["2027-01-13T12:00:00+09:00", undefined]);
    expect(noDeadline.size).toBe(0);
    expect(confirmedOutline({ taskId: "notice", title: notice.name, done: "掲示板に案内を出す", steps: [], project: null, lines: [3] }, lines, { goal: "", actions: [] }))
      .toEqual({ outline: { done: "掲示板に案内を出す", steps: [] }, sure: true });
  });
});
