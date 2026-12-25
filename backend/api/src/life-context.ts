import { z } from "zod";
import { memoryContext, type Replacement } from "./memory-context";
import { conditionText } from "./personal-data";
const add = { action: z.literal("add") };
const update = { action: z.literal("update"), id: z.uuid() };
const remove = { action: z.literal("remove"), id: z.uuid() };
const previousBody = z.string().min(1).max(400);
export const memoryChange = z.union([
  ...memoryContext.options.flatMap(({ shape }) => [
    z.strictObject({ ...add, ...shape }),
    z.strictObject({ ...update, before: previousBody, ...shape }),
  ]),
  z.strictObject({ ...remove, before: previousBody }),
  // 新しい列を加える前から確認を待っている項目。
  z.strictObject(add),
  z.strictObject({ ...update, before: previousBody }),
]);
export type Proposal = { title: string; memoryChange: z.infer<typeof memoryChange>; replacement?: Replacement };

function key(text: string) {
  return text.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}

export function mentionsWorkEstimate(text: string) {
  const normalized = key(text).replace(/\p{Cf}/gu, "");
  const work = normalized.replace(/(?:移動|通勤|通学)(?:時間)?(?:に|は|が)?[0-9一二三四五六七八九十百半]+(?:時間|分)/gu, "")
    .replace(/(?:引っ?越し?|費|料金|代金|価格|費用)の見積もり|見積もり書/gu, "");
  return /所要時間|見積もり|作業時間|目安時間/u.test(work)
    || /[0-9一二三四五六七八九十百半]+(?:時間|分)(?:くらい|ぐらい|ほど|程度)?(?:かか|掛か|必要|見込|を想定)/u.test(work)
    || /[0-9一二三四五六七八九十百半]+(?:時間|分)(?:くらい|ぐらい|ほど|程度)(?:[。、!]|$)/u.test(work);
}

/** 調子を表す値・理由や時間見積もりは個数の合意に含めない。教材などの題名とは区別する。 */
export function privatePlanningContext(text: string) {
  const normalized = conditionText(key(text).replace(/\p{Cf}/gu, ""));
  return /コンディション|調子が|体調(?:が|は|不良|次第)|余裕(?:の目安|[はが]?(?:低|少|高|いつもどおり|[0-9]+点))|回復の傾向|回復度|睡眠不足|寝不足|寝てない|体力が/u.test(normalized)
    || /easetoday|condition_?(?:score|level|note)|recovery_?(?:band|score)|sleep_?(?:band|score|debt)|schedule_?band|heart_?rate|(?:level|sleep|recovery|schedule)["']?[:=]["']?(?:low|mid|high|steady|good)/u.test(normalized)
    || mentionsWorkEstimate(normalized);
}

export function suitableMemory(text: string) {
  const normalized = conditionText(key(text).replace(/\p{Cf}/gu, ""));
  return !/体調|病|薬|診断|治療|症状|通院|健康|血圧|血糖|心拍|脈拍|体温|睡眠|疲労|疲れ|発熱|頭痛|休息|生理|月経|hrv|bpm|medication|illness/u.test(normalized)
    && !privatePlanningContext(normalized)
    && !/風邪|不調|具合が?悪|熱が?(?:出|あ)|寝不足|眠[いくか]|だる[いくか]|しんど|めまい|吐き気|腹痛|(?:頭|腹|腰|喉|おなか)が?痛/u.test(normalized)
    && !/緯度|経度|北緯|南緯|東経|西経|latitude|longitude|(?:lat|lon|lng)[:=][-+−]?\d/u.test(normalized)
    && !/\d{1,3}\.\d+°?[ns]?[,、/][-+−]?\d{1,3}\.\d+/u.test(normalized)
    && !/\d{1,3}\.\d+°?(?:\s*[ns]\s*|\s+)[-+−]?\d{1,3}\.\d+/iu.test(text.normalize("NFKC"));
}
