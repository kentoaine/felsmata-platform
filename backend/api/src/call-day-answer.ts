import { atLocal, PLAN_DAY_START_MINUTE } from "@felsmata/rhythm";
import { z } from "zod";
import { deadlineFrom, deadlineLabel } from "./answer-deadline";
import { answerRecord, optionHash, recordFor, type TaskChange } from "./answer-record";
import type { Selection } from "./day-questions";
import { compact, spokenWindow, unclear } from "./placement-rule";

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

function said(lines: string[]) {
  const speech = lines.map(compact).filter(l => l.startsWith("本人:"))
    .map(l => l.slice(3).replace(/[。!]+$/u, ""))
    .filter(l => l && !/^(?:もしもし|はい|うん|ありがとう(?:ございます)?|お願い(?:します)?|わかった|了解)$/u.test(l));
  if (speech.length !== 1 || !speech[0] || unclear.test(speech[0])) return;
  return speech[0].replace(/^(?:はい|うん)[、,]/u, "").replace(/(?:でお願いします|でお願い|です|よ)$/u, "");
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
      if (speech === "そうする") return true;
      const text = speech.replace(/^(?:そこ|[こそ]の時間)[はを]?/u, "");
      if (target.endsWith("空ける")) return /^空け(?:る|て|といて|ておいて)$/u.test(text);
      const request = text.replace(/避けて$/u, "避ける").replace(/優先して$/u, "優先する");
      return request === target || request === target.split("を")[1];
    }
    case "decline": return /^(?:入れないで|このまま|変えない|そのままにする)$/u.test(speech);
    case "busy": return /^(?:予定)?(?:が|は)?ある$/u.test(speech);
    case "free": return /^(?:予定[がは]?ない|空いてる|ない)$/u.test(speech);
    default: return false;
  }
}

interface Deadline {
  id: string;
  task: Pick<TaskChange, "id" | "updated_at">;
  questionId?: string;
}

export async function spokenDeadline({ id, task, questionId }: Deadline, lines: string[], now: number, zone: string) {
  const speech = said(lines);
  if (!speech) return;
  if (!questionId && !/締め?切|期限|納期|決まった|変更|確定|決定/u.test(speech)) return;
  const due_at = deadlineFrom(speech.replace(/^締め?切り?を相談して[、,]?/u, ""), now, zone);
  if (!due_at || Date.parse(due_at) <= now) return;
  const at = Date.parse(due_at);
  const value = deadlineLabel(at, zone);
  const effect = {
    task: { id: task.id, updated_at: task.updated_at, due_at },
    question: questionId ? { id: questionId, answer: value } : undefined,
  };
  const record = await recordFor(id, { id: (questionId ? "due-" : "ask-") + String(at), effect });
  return { record, label: "締切を" + value + "にする", local: undefined };
}

export async function eveningTime(id: string, hash: string, lines: string[], zone: string) {
  const day = z.iso.date().safeParse(id.slice("evening-".length)).data;
  if (!day) return;
  const opening = lines.map(compact).find(line => line.startsWith("キャラクター:") && line.includes("予定"));
  if (!opening) return;
  const [from, to, extra] = spokenWindow(opening.replace(/「[^」]*」/gu, ""));
  if (from === undefined || to === undefined || from < 0 || to < 0 || extra !== undefined) return;
  const start = atLocal(day, from + (from < PLAN_DAY_START_MINUTE ? 1440 : 0), zone);
  const end = atLocal(day, to + (from < PLAN_DAY_START_MINUTE || to < from ? 1440 : 0), zone);
  if (await optionHash(id, "busy-" + String(start) + "-" + String(end)) === hash) return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

export async function spokenChoice(prompt: StoredPrompt, lines: string[], now: number, zone: string) {
  const { id, options } = prompt;
  const speech = said(lines);
  if (!speech || !options) return;
  const date = options.find(o => o.key === "due" || o.key === "ask");
  const matching = options.filter(o => matches(speech, o));
  const choice = matching[0];
  if (!choice) {
    if (!date?.effect.task) return;
    return spokenDeadline({ id, task: date.effect.task, questionId: date.effect.question?.id }, lines, now, zone);
  }
  if (matching.length > 1) return;
  const { hash, effect, label } = choice;
  const local = choice.key === "busy" ? await eveningTime(id, hash, lines, zone) : undefined;
  if (choice.key === "busy" && !local) return;
  return { record: { id, hash, effect }, label, local };
}
