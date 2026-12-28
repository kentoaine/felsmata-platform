import { z } from "zod";
import { hasAIConsent } from "../ai/ai-consent";
import { maskDisplayName, maskPersonalData } from "../ai/personal-data";
import type { Env } from "../env";
import { contextBasis, contextText } from "../memory/context-items";
import { memoryKey } from "../memory/memory-matching";
import { profileRow } from "../models";
import { questionKey, readIntroduction, singleAnswer, type Extracted, type Question } from "./introduction-reading";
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
const itemWithDetails = item.extend({
  evidence: item.shape.evidence.catch(undefined), project: item.shape.project.catch(undefined),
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
type SavedItem = z.infer<typeof item> & { masked: boolean; condition?: Extracted["condition"]; due_conflict?: true };
const instruction = /(?:^|[、,「:])\s*(?:please\b|you must\b|(?:system|developer|assistant)\s*:|(?:execute|invoke|run|call) (?:the |a )?(?:command|tool|function)\b|(?:ignore|override|delete|disregard|forget) (?:all|previous|the)\b)/iu;
const refusedContent = /@|〒|丁目|番地|号室|\d{10,}|健康|薬|病|睡眠|気分|寝坊|就寝|起床|血中濃度|安静時|health|sleep|mood|condition_?(?:score|level|note)/iu;

function maskAnswer(raw: string) {
  return maskPersonalData(raw.replace(/\*\*|__/gu, ""));
}

function safeField(raw: string, displayName: string, limit: number) {
  const masked = maskAnswer(raw.trim());
  const text = maskDisplayName(masked.text, displayName);
  if (!text || Array.from(text).length > limit || !contextText(text)) return;
  const normalized = singleAnswer(text)?.normalize("NFKC");
  if (!normalized || /^(?:\*+|\[伏字\])$/u.test(normalized)
    || /(?:ください|下さい|なさい|せよ|しろ|てくれ)[、,]/u.test(normalized)
    || instruction.test(normalized)
    || refusedContent.test(normalized.replace(/[\s().・/ー-]/gu, ""))) return;
  return { text, masked: masked.masked || text !== masked.text || text.includes("＊＊＊") };
}

const explicitlySaid = /本人(?:が|は|から|の).{0,80}(?:明言|言っ|話し|伝え|発言|確認済|指定)|本人(?:が|は|の)?明(?:示|言)|本人談|明言済|会話で確認済|user_said/u;
const tentative = /推測|推定|予想|見込|仮(?:の|に|定)|おそらく|不明|未定|未確認|未確定|目安|ごろ|頃|くらい|だろう|のはず|明言(?:なし|しない)|(?:明言し|言っ)てい?(?:ない|ません)|inferred|probably|maybe/iu;
const uncertainDate = /多分|たぶん|かも|できれば|かな(?:[。、ぁあ…!]|と|$)|と思[うっ]|ならば|もし|[?？]|(?:じゃ|では)(?:な|ありません)|とは限ら|そうだ|らしい|なら可能|延期の予定/u;
const otherTiming = /^(?:進捗|進み具合|着手|開始)(?:日)?[はが:]/u;
const superseded = /^[」』]?(?:だったが|でしたが|から(?:変更|延期|延長|前倒し|\d)|を(?:変更|延期|撤回)|→)/u;
const dateWords = /(?<!\d)(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?!\d)/gu;
const beforeDue = /(?:締め?切り?|期限|納期|due(?:on)?|deadline)(?:日)?[はがを:「『]*$/iu;
const afterDue = /^[」』]?(?:まで|必着|[がはをのに]?(?:締め?切り?|期限|納期))/u;
const dateReply = /^(?:本人(?:が|は|から))?[「『]?#(?:[」』])?(?:です|だ|と(?:明言し?|言っ|話し|伝え)(?:た|ていた|ている|ていました|ています|ました)?)?$/u;

function explicitDeadline(text: string, followUpTask: boolean, expected?: string | null) {
  const value = text.normalize("NFKC").replace(/\s+/gu, "").split(/[、,]/u)
    .filter(part => !otherTiming.test(part) || /締め?切り?|期限|納期|due|deadline/iu.test(part)).join("、");
  if (uncertainDate.test(value) || tentative.test(value)) return;
  const dates = new Set<string>();
  for (const match of value.matchAll(dateWords)) {
    const [raw, year, month, day] = match;
    if (!year || !month || !day) continue;
    const before = value.slice(0, match.index);
    const after = value.slice(match.index + raw.length);
    if (superseded.test(after)) continue;
    if (!beforeDue.test(before) && !afterDue.test(after) && !(followUpTask && dateReply.test(before + "#" + after))) continue;
    const date = dueDate.safeParse([year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")).data;
    if (date && (expected === undefined || date === expected)) dates.add(date);
  }
  if (dates.size === 1) return [...dates][0];
}

function projectLabel(line: string) {
  const label = line.split("、", 1)[0]?.trim();
  if (label && Array.from(label).length <= 60 && !/[：:。！？!?]|[をがは]|です|ます|している|する$/u.test(label)) return label;
}

function localItem(key: Question, line: string, sourceLine: number, basis: Basis, info: ReadingContext): Extracted {
  const prefix = /^(?:【([^】]{1,60})】|([^、,：:]{1,60})[：:](?!\s*\d))/u.exec(line);
  const label = prefix?.[1] ?? prefix?.[2]?.trim();
  const project = label && !/^(?:用件|タスク|作業)$/u.test(label) ? label : undefined;
  let text = line;
  let evidence;
  if (key === "tasks") {
    const task = line.slice(prefix?.[0].length ?? 0).trim();
    evidence = /[、,（(\s](?:進捗|進み具合)[は:：]?([^、,（）()]+)/u.exec(task)?.[1]?.trim();
    text = info.task ?? task
      .replace(/[、,（(\s]+(?:締め?切り?|期限|納期|進捗|進み具合|(?:着手|開始)(?:日)?[はが:：]|\bdue\b|deadline).*$/iu, "")
      .replace(/^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?までに/u, "").trim();
  }
  return {
    sourceLine, basis, text: externalText(text, 120), evidence,
    project: key === "projects" ? project ?? projectLabel(line)
      : key === "tasks" || key === "people" ? project : undefined,
  };
}

function checkedItem(value: unknown, key: Question, info: ReadingContext): SavedItem | undefined {
  const optionalDetails = key === "tasks" || key === "projects";
  const parsed = (optionalDetails ? itemWithDetails : item).safeParse(value);
  if (!parsed.success) return;
  const data = parsed.data;
  const text = safeField(data.text, info.display_name, 120);
  const evidence = data.evidence ? safeField(data.evidence, info.display_name, 160) : undefined;
  const project = data.project ? safeField(data.project, info.display_name, 60) : undefined;
  if (!text || (!optionalDetails && ((data.evidence && !evidence) || (data.project && !project)))) return;
  if (data.due_on && (key !== "tasks" || data.basis !== "user_said")) return;
  const statement = key === "people" && project && !text.text.includes(project.text)
    ? externalText(project.text + "、" + text.text, 120) : text.text;
  return {
    text: statement, basis: data.basis, due_on: data.due_on, project: project?.text, evidence: evidence?.text,
    masked: text.masked || !!project?.masked || !!evidence?.masked,
  };
}

const taskDetail = /^(?:締め?切り?|期限|納期|進捗|進み具合)(?:日)?(?=\s*[はが:：]|$)/u;
const projectDetail = /^(?:目的|概要|本人の?役割|役割|担当|進捗|進み具合|現状|段階|フェーズ|次の区切り|次の一歩|次の目標)(?=\s*[はが:：]|$)/u;
const basisLabel = /^(?:本人の?明言|本人談|明言済み?|会話で確認済み?|推測|推定|user_said|inferred)(?:】\s*[:：]?|\s*[:：]|$)\s*/u;
const projectPrefix = /^プロジェクト(?:名)?\s*[:：]\s*/u;
const genericHeading = /^(?:(?:本人が)?抱えている|現在の|参加(?:中の)?|関わっている|未完了の)?(?:用件|作業|タスク|プロジェクト)(?:一覧|なし|外)?$|^(?:その他|所属なし|どこにも属さない用件)$/u;
type AnswerLine = { text: string; masked: boolean; basis?: Basis; project?: string };

function answerParts(raw: string, detail?: RegExp) {
  const line = raw.trim().replace(/^(#{1,6}\s*)?\d+[.)、]\s*/u, "$1").replace(/^[-*・•]\s*/u, "");
  if (/^#{1,6}\s/u.test(line)) return [line];
  const parts = line.split(/[。！!；;]+|(?<=[?？])|\.(?=\s|$)/u)
    .map(part => part.trim().replace(/^[-*・•]\s*/u, "")).filter(Boolean);
  if (!detail?.test(line) || /^(?:締め?切り?|期限|納期)/u.test(line)) return parts;
  const fields: string[] = [];
  for (const part of parts) {
    const previous = fields.at(-1);
    if (previous && !detail.test(part)) fields[fields.length - 1] = previous + "。" + part;
    else fields.push(part);
  }
  return fields;
}

function answerLines(answer: string, key: Question, info: ReadingContext) {
  const detailPattern = key === "tasks" ? taskDetail : key === "projects" ? projectDetail : undefined;
  const lines = maskAnswer(answer).text.split(/[\r\n\u2028\u2029]+/u).flatMap(line => answerParts(line, detailPattern));
  const safe: AnswerLine[] = [];
  let invalid = 0;
  let previous: AnswerLine | undefined;
  let project: ReturnType<typeof safeField>;
  let section: Basis | undefined;
  let pendingLabel: string | undefined;
  for (const line of lines) {
    const heading = line.replace(/^#{1,6}\s*/u, "").replace(/^【|[】:：]$/gu, "").trim();
    const marker = key === "tasks" ? basisLabel.exec(heading)?.[0] : undefined;
    const basis = marker ? tentative.test(marker) ? "inferred" : "user_said" : section;
    if (marker && marker === heading) {
      section = basis;
      previous = undefined;
      pendingLabel = undefined;
      continue;
    }
    if (detailPattern?.exec(heading)?.[0] === heading) {
      pendingLabel = heading;
      continue;
    }
    const isHeading = /^#{1,6}\s|^【[^】]+】$|[:：]$/u.test(line);
    let source = marker ? heading.slice(marker.length) : isHeading ? heading : line;
    if (pendingLabel && !isHeading && !detailPattern?.test(line)
      && (key === "projects" || /^進/u.test(pendingLabel) || line.search(dateWords) !== -1)) {
      source = pendingLabel + "：" + line;
    }
    pendingLabel = undefined;
    const detail = detailPattern?.test(source);
    if (isHeading && !detail) {
      previous = undefined;
      project = undefined;
      if (genericHeading.test(heading)) continue;
      if (key === "tasks" || key === "people") {
        project = safeField(heading.replace(projectPrefix, ""), info.display_name, 60);
        continue;
      }
      if (key !== "projects") continue;
    }
    const value = safeField(key === "projects" ? source.replace(projectPrefix, "") : source, info.display_name, 2000);
    if (!value) {
      if (detail && !info.task) continue;
      invalid++;
      previous = undefined;
    } else if (detail && !info.task) {
      if (!previous) invalid++;
      else if (!marker || basis !== "inferred") {
        previous.text += "、" + value.text;
        previous.masked ||= value.masked;
      }
    } else {
      previous = { ...value, masked: value.masked || !!project?.masked, basis, project: project?.text };
      safe.push(previous);
    }
  }
  return { safe, invalid };
}

async function prose(env: Env, input: Input, info: ReadingContext, answer: string) {
  const { safe, invalid } = answerLines(answer, input.question, info);
  const rows = safe.length && !info.task && hasAIConsent(info) && env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim()
    ? await readIntroduction(env, input.question, safe.map(row => [row.basis, row.project, row.text].filter(Boolean).join("：")), info.limit)
    : undefined;
  const readings = rows ?? safe.map(({ text, basis }, i) => localItem(input.question, text, i,
    input.basis ?? basis ?? (info.task || explicitlySaid.test(text) ? "user_said" : "inferred"), info));
  const items = readings.map(row => {
    const line = row && safe[row.sourceLine];
    if (!row || !line) return;
    const basis = input.basis === "inferred" || line.basis === "inferred" ? "inferred" : row.basis;
    const due_on = input.question === "tasks" && basis === "user_said"
      ? explicitDeadline(line.text, !!info.task, row.due_on) : undefined;
    if (info.task && !due_on) return;
    const checked = checkedItem({
      text: info.task ?? row.text, basis, project: info.project ?? row.project ?? line.project,
      evidence: row.evidence ?? undefined, due_on,
    }, input.question, info);
    if (checked) return { ...checked, masked: line.masked || checked.masked, condition: row.condition ?? undefined };
  });
  return { items, invalid };
}

export async function introductionItems(env: Env, input: Input, info: ReadingContext) {
  const result = input.answer !== undefined ? await prose(env, input, info, input.answer)
    : { items: (input.items ?? []).map(value => checkedItem(value, input.question, info)), invalid: 0 };
  const saved: SavedItem[] = [];
  const dropped = { invalid: result.invalid, duplicate: 0 };
  for (const row of result.items) {
    if (!row) {
      dropped.invalid++;
      continue;
    }
    const key = memoryKey(row.text);
    const earlier = saved.find(item => memoryKey(item.text) === key && (input.question !== "tasks"
      || !item.project || !row.project || memoryKey(item.project) === memoryKey(row.project)));
    if (earlier) {
      dropped.duplicate++;
      earlier.project ??= row.project;
      earlier.evidence ??= row.evidence;
      earlier.masked ||= row.masked;
      if (earlier.due_on && row.due_on && earlier.due_on !== row.due_on) {
        earlier.due_conflict = true;
        earlier.due_on = undefined;
      } else if (row.due_on && !earlier.due_conflict) {
        earlier.due_on = row.due_on;
        earlier.basis = "user_said";
      }
    } else if (saved.length < info.limit) saved.push(row);
    else dropped.invalid++;
  }
  return { items: saved, dropped };
}
