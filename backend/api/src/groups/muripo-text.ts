import { localIso } from "@felsmata/rhythm";
import { z } from "zod";
import { suitableMemory } from "../memory/life-context";

export const draftStyle = z.strictObject({
  kind: z.enum(["decline", "reschedule", "async"]),
  tone: z.enum(["polite", "brief"]),
});
export type DraftStyle = z.infer<typeof draftStyle>;
const marker = "{{meeting}}";
const meeting = `「${marker}」`;
const requests = {
  decline: {
    brief: [`${meeting}は欠席します。`, `${meeting}への参加を見送ります。`],
    polite: [`${meeting}は欠席いたします。`, `今回は${meeting}への参加を辞退いたします。`],
  },
  reschedule: {
    brief: [`${meeting}の日程を変更できますか。`, `${meeting}を別の日に移せますか。`],
    polite: [`${meeting}の日程を変更していただけますか。`, `${meeting}を別の日時に調整できないでしょうか。`],
  },
  async: {
    brief: [`${meeting}には非同期で参加できますか。`, `${meeting}には文面で参加したいです。`],
    polite: [`${meeting}には非同期で参加してもよろしいでしょうか。`, `${meeting}にはメッセージで参加できれば幸いです。`],
  },
} as const;
function wording({ kind, tone }: DraftStyle) {
  return {
    greetings: tone === "brief" ? ["", "お疲れさまです。"] : ["", "お疲れさまです。", "お世話になっております。"],
    requests: requests[kind][tone],
    closings: tone === "brief" ? [""] : ["", "よろしくお願いいたします。", "どうぞよろしくお願いします。"],
  };
}

export function draftInstructions(style: DraftStyle) {
  return [
    "会議の参加者に向けた日本語の連絡文を作り、本文だけを返してください。",
    "decline は辞退、reschedule は日程の変更、async は非同期での参加です。polite は丁寧に、brief は簡潔にします。",
    "次の各配列から一つずつ選び、順にそのまま連結します。空文字は省略です。改行や理由、注釈は加えません。",
    JSON.stringify(wording(style)),
  ].join("\n");
}

export function validDraft(text: string, style: DraftStyle) {
  if (text.length < 16 || text.length > 140 || text.split(marker).length !== 2) return false;
  const { greetings, requests, closings } = wording(style);
  return requests.some(request => greetings.some(greeting =>
    closings.some(closing => text === greeting + request + closing)));
}

export function template({ kind, tone }: DraftStyle) {
  return requests[kind][tone][0] + (tone === "brief" ? "" : "よろしくお願いいたします。");
}

export function referenceTitle(title: string, fallback: "会議" | "タスク") {
  const compact = title.normalize("NFKC").replace(/\s/gu, "");
  const unsafe = !compact || !suitableMemory(title)
    || /[!@#<>{}「」\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20e3]|https?:|\w+:\/\/|www\.|[\p{L}\d]\.[a-z]{2}/iu.test(compact)
    || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)
    || /必ず|治[するり]|効果|予防|処方|受診|検診|体重|血中酸素|点数|スコア|[\d一二三四五六七八九十百零〇]点|\d(?:°[CF]?|mmHg|拍\/分)|べき|ください|休みましょう/iu.test(compact);
  return unsafe ? fallback : title;
}

export function insertMeeting(text: string, title: string) {
  return text.replace(marker, () => referenceTitle(title, "会議"));
}

export const meetingReference = z.strictObject({
  title: z.string(), start_at: z.iso.datetime({ offset: true }), end_at: z.iso.datetime({ offset: true }), action_id: z.uuid(),
});

export function meetingFooter({ title, start_at, end_at }: z.infer<typeof meetingReference>, zone: string) {
  const date = (at: string) => localIso(Date.parse(at), zone).slice(0, 16).replace("T", " ");
  return `\n会議「${referenceTitle(title, "会議")}」 ${date(start_at)}〜${date(end_at)}（${zone}）`;
}
