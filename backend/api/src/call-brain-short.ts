import type { Answer } from "./call-brain-answer";
import type { HeardHistory, ShortStage } from "./call-brain-history";
import type { TurnContext } from "./call-brain-session";
import { GOODBYE } from "./call-brain-speech";
import { compact } from "./placement-rule";

const stages: Record<ShortStage, { maxTurns: number; tools: string[]; line: (call: TurnContext) => string }> = {
  open: { maxTurns: 1, tools: [], line: call => call.opening },
  ask: {
    maxTurns: 1, tools: ["try_plan", "propose", "note_item"],
    line: call => call.short === "before_event" ? "それまでの動きはこれでよさそう？"
      : call.short === "action" ? "今から始められそう？" : "どこを調整するか、あとで確認する？",
  },
  close: { maxTurns: 1, tools: ["end_call"], line: () => GOODBYE },
};

const ending = /(?:電話|通話)(?:を)?(?:切|終)|もういい|またね|さようなら|話せ(?:ない|ません|へん)|(?:もう|今は)無理|また今度|おやすみ|バイバイ|切って|切りたい|今日はここまで|おしまい|終わりにし|終わりたい/u;
export function wantsToEnd(text: string) {
  return ending.test(compact(text));
}

export function shortRemaining(call: Pick<TurnContext, "short" | "startedAt">) {
  return call.short ? Math.max(0, call.startedAt + 30_000 - Date.now()) : Infinity;
}

export function closeShort(answer: Answer) {
  answer.record.stage = "close";
  if (stages.close.tools.includes("end_call")) answer.system("end_call", "short_call_complete");
}

function nextStage(call: TurnContext, history: HeardHistory): ShortStage {
  const count = (stage: ShortStage) => history.delivered.filter(r => r.stage === stage).length;
  if (!shortRemaining(call) || wantsToEnd(history.latest)
      || count("close") >= stages.close.maxTurns || count("ask") >= stages.ask.maxTurns) return "close";
  if (!history.opened && count("open") < stages.open.maxTurns && !history.latest) return "open";
  return "ask";
}

export async function shortTurn(answer: Answer) {
  const { call, history } = answer.input;
  const stage = nextStage(call, history);
  answer.record.stage = stage;
  const script = stages[stage];
  if (stage === "close") {
    if (history.approved && shortRemaining(call) && !wantsToEnd(history.latest) && stages.ask.tools.includes("note_item")) {
      answer.note(history.approved);
    }
    closeShort(answer);
    return;
  }
  if (stage === "open") {
    answer.acknowledge();
    answer.say(script.line(call));
    return;
  }

  const text = compact(history.latest).replace(/十五分/gu, "15分");
  if (call.topic === "resolved" || call.topic === "inactive") {
    if (!text || /^(?:はい|うん|いいえ|ううん|大丈夫|ない|ないよ|ありません|特にない|結構|ありがとう)[。!]*$/u.test(text)) closeShort(answer);
    else answer.acknowledge();
    return;
  }
  const focus = call.plan?.focus;
  const index = call.tasks.findIndex(t => t.id === focus);
  const decline = /今日(?:は|の分は)?(?:やめ|休|しない|やらな|見送)|明日|明後日|(?:分後|時半?|:\d\d)|後回し|先送り/u.test(text);
  const later = /^(?:後で|あとで|15分)[。!]*$/u.test(text);
  if (index >= 0 && (decline || (call.short === "action" && later)) && script.tools.includes("try_plan")) {
    await answer.use("try_plan", { task: "t" + String(index + 1), kind: "postpone" }, decline ? text : "15分後");
    return;
  }
  if (later || /やめて|やめる|やめとく|結構|いらない|いいえ|ううん|今は難しい/u.test(text)) {
    closeShort(answer);
    return;
  }
  const candidate = call.plan?.candidates.find(c => c.taskId === focus);
  if (candidate && script.tools.includes("propose")) {
    await answer.use("propose", { candidateId: candidate.id });
    return;
  }
  answer.acknowledge();
  answer.say(script.line(call));
}
