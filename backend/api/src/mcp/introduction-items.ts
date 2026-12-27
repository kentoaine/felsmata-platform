import { z } from "zod";
import { hasAIConsent } from "../ai/ai-consent";
import { maskDisplayName, maskPersonalData } from "../ai/personal-data";
import type { Env } from "../env";
import { contextBasis, contextText } from "../memory/context-items";
import { memoryKey } from "../memory/memory-matching";
import { profileRow } from "../models";
import { unclear } from "../planning/placement-rule";
import { questionKey, readIntroduction, type Extracted, type Question } from "./introduction-reading";
import { externalText } from "./mcp-content";

export const followUp = z.int().min(1).max(3);
export const itemLimit = z.union([z.literal(3), z.literal(12)]);
export const readingContext = profileRow.pick({ ai_consent_version: true, ai_consent_at: true, display_name: true }).extend({
  limit: itemLimit, task: z.string().nullable(), project: z.string().nullable(), titles: z.string().array().max(12).nullable(),
});
type ReadingContext = z.infer<typeof readingContext>;

export function introductionField(max: number) {
  return z.string().refine(value => value.length <= max * 2 && Array.from(value).length <= max && !/\p{Cs}/u.test(value))
    .meta({ maxLength: max });
}

const dueDate = z.iso.date().refine(date => !date.startsWith("0000-"));
const item = z.strictObject({
  text: introductionField(120).min(1), basis: contextBasis, evidence: introductionField(160).min(1).optional(),
  due_on: dueDate.optional().describe("tasks で本人が明言した締切だけ。YYYY-MM-DD"),
  project: introductionField(60).min(1).nullish(),
});
export const answerIntroductionInput = z.strictObject({
  id: z.uuid().describe("get_introduction が返した id"),
  question: questionKey.describe("いま答える問いの key"),
  follow_up: followUp.optional().describe("深掘りの問いに付いている番号。同じ番号で答える"),
  answer: introductionField(2000).optional().describe("2000字までの自由な文章。分からなければ空文字。items と片方だけ送る"),
  basis: contextBasis.optional().describe("自由文全体が本人の明言なら user_said、推測なら inferred。混在時は本文で区別する"),
  items: item.array().max(12).optional().describe("項目に分けて答える場合だけ。分からなければ空の配列"),
});
export const answerBatch = answerIntroductionInput.extend({ items: z.unknown().array().max(12).optional() })
  .refine(input => input.answer !== undefined ? input.items === undefined : input.items !== undefined && input.basis === undefined);

type Input = z.infer<typeof answerBatch>;
type Basis = z.infer<typeof contextBasis>;
type SavedItem = z.infer<typeof item> & { masked: boolean; condition?: Extracted["condition"] };
const instruction = /(?:^|[、,「:])\s*(?:please\b|you must\b|(?:system|developer|assistant)\s*:|(?:execute|invoke|run|call) (?:the |a )?(?:command|tool|function)\b|(?:ignore|override|delete|disregard|forget) (?:all|previous|the)\b)/iu;
const refusedContent = /@|〒|丁目|番地|号室|\d{10,}|健康|薬|病|睡眠|気分|寝坊|就寝|起床|血中濃度|安静時|health|sleep|mood|condition_?(?:score|level|note)/iu;
const unknownAnswer = /^(?:特に|ほかには|よく)?(?:なし|ない|不明|分からない|わからない|分かりません|わかりません|知らない|未定|unknown|none|n\/a)(?:です)?$/iu;

function safeField(raw: string, displayName: string, limit: number) {
  const masked = maskPersonalData(raw.trim());
  const text = maskDisplayName(masked.text, displayName);
  if (!text || Array.from(text).length > limit || !contextText(text)) return;
  const normalized = text.normalize("NFKC").replace(/[。!?]+$/u, "").trim();
  if (!normalized || /^(?:\*+|\[伏字\])$/u.test(normalized) || /[。!?]|\.\s/u.test(normalized)
    || /(?:ください|下さい|なさい|せよ|しろ|てくれ)[、,]/u.test(normalized)
    || unknownAnswer.test(normalized) || instruction.test(normalized)
    || refusedContent.test(normalized.replace(/[\s().・/ー-]/gu, ""))) return;
  return { text, masked: masked.masked || text !== masked.text || text.includes("＊＊＊") };
}

const explicitlySaid = /本人(?:が|は|から|の).{0,80}(?:明言|言っ|話し|伝え|発言|確認済|指定)|本人(?:が|は|の)明示|本人談|user_said/u;
const tentative = /推測|推定|見込|仮の|仮に|おそらく|不明|未定|未確認|未確定|目安|ごろ|頃|くらい|ではない|明言(?:なし|しない|していない)|言っていない|inferred|probably|maybe/iu;
const dateWords = /(?<!\d)(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?!\d)/gu;

function explicitDeadline(text: string, basis: Basis, followUpTask: boolean) {
  const value = text.normalize("NFKC").replace(/\s+/gu, "");
  if (basis !== "user_said" || unclear.test(value) || tentative.test(value)) return;
  const matches = [...value.matchAll(dateWords)];
  const [, year, month, day] = matches[0] ?? [];
  if (matches.length !== 1 || !year || !month || !day) return;
  const marked = value.replace(dateWords, "#");
  const due = /(?:締め?切り?|期限|納期|due(?:on)?|deadline)(?:日)?[はがを:「]*#|#(?:日)?(?:まで|必着|[がはをのに]?(?:締め?切り?|期限|納期))/iu;
  if (!due.test(marked) && !(followUpTask && /^(?:本人(?:が|は))?[「『]?#(?:[」』]|と明言|です|だ)?$/u.test(marked))) return;
  return dueDate.safeParse([year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")).data;
}

function localItem(key: Question, line: string, sourceLine: number, basis: Basis, info: ReadingContext): Extracted {
  const prefix = /^(?:【([^】]{1,60})】|(.{1,60}?)(?:[：:](?!\d)|では))/u.exec(line);
  const project = info.project ?? prefix?.[1] ?? prefix?.[2]?.trim();
  let text = line;
  let evidence;
  if (key === "tasks") {
    const task = line.slice(prefix?.[0].length ?? 0).trim();
    evidence = /[、,（(\s](?:進捗|進み具合)[は:：]?([^、,（）()]+)/u.exec(task)?.[1]?.trim();
    text = info.task ?? task
      .replace(/[、,（(\s]+(?:締め?切り?|期限|納期|進捗|進み具合|\bdue\b|deadline).*$/iu, "")
      .replace(/^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?までに/u, "").trim();
  }
  return {
    sourceLine, basis, text: externalText(text, 120), evidence,
    project: key === "projects" ? project ?? (Array.from(line).length <= 60 ? line : undefined)
      : key === "tasks" || key === "people" ? project : undefined,
  };
}

function checkedItem(value: unknown, key: Question, info: ReadingContext): SavedItem | undefined {
  const parsed = item.safeParse(value);
  if (!parsed.success) return;
  const data = parsed.data;
  const text = safeField(data.text, info.display_name, 120);
  const evidence = data.evidence ? safeField(data.evidence, info.display_name, 160) : undefined;
  const project = data.project ? safeField(data.project, info.display_name, 60) : undefined;
  if (!text || (data.evidence && !evidence) || (data.project && !project)) return;
  if (data.due_on && (key !== "tasks" || data.basis !== "user_said")) return;
  return {
    text: text.text, basis: data.basis, due_on: data.due_on, project: project?.text, evidence: evidence?.text,
    masked: text.masked || !!project?.masked || !!evidence?.masked,
  };
}

function answerLines(answer: string, key: Question, info: ReadingContext) {
  const lines = maskPersonalData(answer).text.split(/[。！？!?\r\n\u2028\u2029；;]+|\.(?=\s|$)/u)
    .map(line => line.trim().replace(/^(?:[-*・•]\s*|\d+[.)、]\s*)/u, "")).filter(Boolean);
  const safe: { text: string; masked: boolean }[] = [];
  let invalid = 0;
  let previous;
  for (const line of lines) {
    const value = safeField(line, info.display_name, 2000);
    if (!value) {
      invalid++;
      previous = undefined;
    } else if (key === "tasks" && !info.task && /^(?:締め?切り?|期限|納期|進捗|進み具合)(?:日)?[はが:：]/u.test(line)) {
      if (!previous) invalid++;
      else {
        previous.text += "、" + value.text;
        previous.masked ||= value.masked;
      }
    } else {
      safe.push(value);
      previous = value;
    }
  }
  return { safe, invalid };
}

async function prose(env: Env, input: Input, info: ReadingContext, answer: string) {
  const { safe, invalid } = answerLines(answer, input.question, info);
  const rows = safe.length && !info.task && hasAIConsent(info) && env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim()
    ? await readIntroduction(env, input.question, safe.map(row => row.text), info.limit) : undefined;
  const basisAt = (line: string) => input.basis ?? (explicitlySaid.test(line) ? "user_said" : "inferred");
  const readings = rows ?? safe.map(({ text }, i) => localItem(input.question, text, i, basisAt(text), info));
  const items = readings.map(row => {
    const line = row && safe[row.sourceLine];
    if (!row || !line) return;
    const basis = input.basis ?? (explicitlySaid.test(line.text) ? "user_said" : row.basis);
    const date = explicitDeadline(line.text, basisAt(line.text), !!info.task);
    const due_on = input.question === "tasks" && (!rows || row.due_on === date) ? date : undefined;
    if (info.task && !due_on) return;
    const checked = checkedItem({
      text: info.task ?? row.text, basis, project: info.project ?? row.project ?? undefined,
      evidence: row.evidence ?? undefined, due_on,
    }, input.question, info);
    if (checked) return { ...checked, masked: line.masked || checked.masked, condition: row.condition ?? undefined };
  });
  return { items, invalid };
}

export async function introductionItems(env: Env, input: Input, info: ReadingContext) {
  const result = input.answer !== undefined ? await prose(env, input, info, input.answer)
    : { items: (input.items ?? []).map(value => checkedItem(value, input.question, info)), invalid: 0 };
  const saved = new Map<string, SavedItem>();
  const conflictingDates = new Set<string>();
  const dropped = { invalid: result.invalid, duplicate: 0 };
  for (const row of result.items) {
    if (!row) {
      dropped.invalid++;
      continue;
    }
    const key = memoryKey(row.text);
    const earlier = saved.get(key);
    if (earlier) {
      dropped.duplicate++;
      earlier.project ??= row.project;
      earlier.evidence ??= row.evidence;
      earlier.masked ||= row.masked;
      if (earlier.due_on && row.due_on && earlier.due_on !== row.due_on) {
        conflictingDates.add(key);
        earlier.due_on = undefined;
      } else if (row.due_on && !conflictingDates.has(key)) {
        earlier.due_on = row.due_on;
        earlier.basis = "user_said";
      }
    } else if (saved.size < info.limit) saved.set(key, row);
    else dropped.invalid++;
  }
  return { items: [...saved.values()], dropped };
}
