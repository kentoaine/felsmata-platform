import { atLocal, localDate, PLAN_DAY_START_MINUTE } from "@felsmata/rhythm";
import { z } from "zod";
import { deadlineFrom, deadlineLabel } from "../planning/answer-deadline";
import { answerRecord, optionHash, recordFor, type TaskChange } from "../planning/answer-record";
import { settledReply } from "./call-speech";
import { monthDates } from "./call-task-speech";
import type { Selection } from "../planning/day-questions";
import { dateWord } from "../planning/one-off-plan";
import { compact, spokenWindow } from "../planning/placement-rule";

const option = answerRecord.omit({ id: true }).extend({ key: z.string(), label: z.string() });
export const storedPrompt = z.strictObject({ id: z.string(), options: option.array().optional(), localHash: z.hash("sha256").optional() });
type StoredOption = z.infer<typeof option>;
type StoredPrompt = z.infer<typeof storedPrompt>;

export async function callPrompt(selection: Selection | undefined): Promise<StoredPrompt | undefined> {
  if (!selection?.question.contact) return;
  const { id } = selection.question;
  const options = await Promise.all(selection.choices.map(async choice => {
    const { hash, effect } = await recordFor(id, choice);
    const key = choice.id.replace(/-.*/u, "");
    return { key, label: choice.label, hash, effect };
  }));
  return { id, options };
}

function specifiesWindow(speech: string) {
  return !!speech.match(dateWord) || /午前|午後|朝|昼|夕方|夜|週末|平日|[今来毎先]週|[今来毎先]月|今晩|昨日|[前後]は|[前後]に/u.test(speech);
}

function asksToKeepFree(speech: string) {
  if (specifiesWindow(speech)) return false;
  const reason = /^([^、,。!?]+)(?:から|ので)[、,]?(?=そこ|[こそ]の時間)/u.exec(speech);
  if (reason?.[1]) {
    const context = reason[1].replace(/(?:\d+時間(?:半|\d+分)?|\d+分間?)(?!間?[前後])/gu, "");
    if (!context || /[\d時]/u.test(context)) return false;
  }
  const request = speech.slice(reason?.[0].length ?? 0);
  return /^(?:(?:そこ|[こそ]の時間)[はを]?)?空け(?:る|(?:て|といて|ておいて)(?:ほしい|欲しい|ください)?)$/u.test(request);
}

function matches(speech: string, { key, label }: StoredOption) {
  const target = compact(label);
  if (key === "due" || key === "ask") return false;
  if (target === speech) return true;
  switch (key) {
    case "count": return speech.replace(/で$/u, "") === target.replace(/で計算$/u, "");
    case "first": return speech.replace(/から(?:始める)?$/u, "") === target.replace(/から(?:始める)?$/u, "");
    case "prep": {
      const title = target.replace(/の下準備.*$/u, "").replace(/[「」]/gu, "");
      const text = speech.replace(/[「」]/gu, "").replace(/(?:任せて|頼む)$/u, "任せる");
      return text === title + "の下準備をAIに任せる" || /^(?:下準備を)?AIに任せる$/iu.test(text);
    }
    case "move": return speech.replace(/[「」]/gu, "") === target.replace(/[「」]/gu, "").replace("の開始指定を外して", "を");
    case "accept": {
      if (target === "この時間を空ける") return asksToKeepFree(speech);
      const text = speech.replace(/^(?:そこ|[こそ]の時間)[はを]?/u, "");
      const request = text.replace(/避けて$/u, "避ける").replace(/優先して$/u, "優先する");
      return request === target || request === target.split("を")[1];
    }
    case "decline": return (target === "入れない" && speech === "入れないで") || /^(?:このまま|変えない|そのままにする)$/u.test(speech);
    case "busy": return asksToKeepFree(speech) || /^(?:予定[がは]?)?ある$/u.test(speech)
      || (/^.{1,12}が(?:ある|入って(?:い)?る)$/u.test(speech) && !specifiesWindow(speech) && !/[0-9]|時|余裕|暇|空き|質問|こと|用件/u.test(speech));
    case "free": return /^(?:(?:予定[がは]?)?(?:特に|何も)?ない|空いて(?:い)?る)$/u.test(speech);
    default: return false;
  }
}

interface Deadline {
  id: string;
  task: Pick<TaskChange, "id" | "updated_at">;
  questionId?: string;
}

function decidedDeadline(speech: string, questionId: string | undefined, now: number, zone: string) {
  if (!questionId && !/締め?切|期限|納期|決まった|変更|確定|決定/u.test(speech)) return;
  const answer = monthDates(speech.replace(/^締め?切り?を相談して[、,]?/u, "").replace(/までに$/u, "まで"), localDate(now, zone));
  return deadlineFrom(answer, now, zone, "dayOrTime");
}

export async function spokenDeadline(target: Deadline, lines: string[], now: number, zone: string) {
  const due = settledReply(lines, speech => decidedDeadline(speech, target.questionId, now, zone));
  if (due) return deadlineAnswer(target, due, now, zone);
}

async function deadlineAnswer({ id, task, questionId }: Deadline, due: string, now: number, zone: string) {
  const dateOnly = z.iso.date().safeParse(due).success;
  const at = dateOnly ? atLocal(due, 23 * 60 + 59, zone) : Date.parse(due);
  if (at <= now) return;
  const due_at = new Date(at).toISOString();
  const value = deadlineLabel(at, zone, dateOnly);
  const effect = {
    task: { id: task.id, updated_at: task.updated_at, due_at },
    question: questionId ? { id: questionId, answer: value } : undefined,
  };
  const record = await recordFor(id, { id: (questionId ? "due-" : "ask-") + String(at), effect });
  return { record, label: "締切を" + value + "にする", local: undefined };
}

export async function eveningTime(id: string, hash: string, lines: string[], zone: string, key: "busy" | "free" = "busy") {
  const day = z.iso.date().safeParse(id.slice("evening-".length)).data;
  if (!day) return;
  const opening = lines.map(compact).find(line => line.startsWith("キャラクター:") && line.includes("予定"));
  if (!opening) return;
  const [from, to, extra] = spokenWindow(opening.replace(/「[^」]*」/gu, ""));
  if (from === undefined || to === undefined || from < 0 || to < 0 || extra !== undefined) return;
  const start = atLocal(day, from + (from < PLAN_DAY_START_MINUTE ? 1440 : 0), zone);
  const end = atLocal(day, to + (from < PLAN_DAY_START_MINUTE || to < from ? 1440 : 0), zone);
  if (await optionHash(id, key + "-" + String(start) + "-" + String(end)) === hash) return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

export async function spokenChoice(prompt: StoredPrompt, lines: string[], now: number, zone: string) {
  const { id, options } = prompt;
  if (!options) return;
  const date = options.find(o => o.key === "due" || o.key === "ask");
  const thisEvening = id === "evening-" + localDate(now, zone);
  const choice = settledReply<StoredOption | string>(lines, speech => {
    if (thisEvening) speech = speech.replace(/^(?:今日|きょう|本日)[はも]?/u, "");
    const matching = options.filter(o => matches(speech, o));
    if (matching.length > 1) return null;
    return matching[0] ?? (date && decidedDeadline(speech, date.effect.question?.id, now, zone));
  });
  if (!choice) return;
  if (typeof choice === "string") {
    if (!date?.effect.task) return;
    return deadlineAnswer({ id, task: date.effect.task, questionId: date.effect.question?.id }, choice, now, zone);
  }
  const { key, hash, effect, label } = choice;
  const evening = key === "busy" || key === "free";
  const slot = evening ? await eveningTime(id, hash, lines, zone, key) : undefined;
  if (evening && !slot) return;
  return { record: { id, hash, effect }, label, local: key === "busy" ? slot : undefined };
}
