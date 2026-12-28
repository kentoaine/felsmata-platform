import {
  addDays, atLocal, localDate, localMinuteOfDay, planDayStart, projectSchedule, tryChange, verifyDecision,
  type Alternative, type EngineInput, type Placed, type Projection, type Trial,
} from "@felsmata/rhythm";
import { z } from "zod";
import { clockOn } from "../../planning/answer-deadline";
import { spokenTitle } from "./call-brain-speech";
import { deadlineWindow, placeChange } from "../brief/phrases";
import type { CallProjection } from "../../planning/day-plan";
import { MINUTE } from "../../planning/day-projection";
import { dateWord, spokenDate } from "../../planning/one-off-plan";
import { compact } from "../../planning/placement-rule";
import { clockTime } from "../../planning/question-text";

export type CheckedEffect = { taskId: string } & ({ startAt: string } | { dueAt: string });
export interface CallCandidate {
  id: string;
  taskId: string;
  kind: "start" | "postpone" | Alternative["kind"];
  speech: string;
  slot?: Pick<Placed, "start" | "title" | "actionId">;
  effect?: CheckedEffect;
}
export interface CheckedPlan {
  engine: EngineInput;
  candidates: CallCandidate[];
  focus?: string;
  target?: CallTarget;
  moved?: Placed;
  verified: boolean;
}
export type CallTarget = { actionId: string; started: boolean | undefined } | { taskId: string };
export const trialKind = z.enum(["postpone", "split", "move", "prep"]);
export type TrialResult =
  | { outcome: "unknown" }
  | { outcome: "fits"; candidate: CallCandidate }
  | { outcome: "short"; reason: string; candidate?: CallCandidate };

export function beforeSleep({ now, date, timeZone }: EngineInput) {
  const next = addDays(date, 1);
  return localDate(now, timeZone) === next && now < planDayStart(next, timeZone);
}

export function when(at: number, engine: EngineInput, kind: "start" | "deadline" = "start") {
  const { now, timeZone } = engine;
  const day = localDate(at, timeZone);
  const overnight = beforeSleep(engine);
  const today = overnight ? engine.date : localDate(now, timeZone);
  const next = addDays(today, 1);
  const date = day === today || (overnight && day === next && at < planDayStart(next, timeZone)) ? "今日"
    : day === next ? (overnight ? "起きてから" : "明日")
    : String(Number(day.slice(5, 7))) + "月" + String(Number(day.slice(8))) + "日";
  const minute = localMinuteOfDay(at, timeZone);
  if (kind === "deadline" && minute === 23 * 60 + 59) return date;
  return date + (kind === "deadline" || date === "起きてから" ? "の" : "") + clockTime(minute);
}

function slots({ decision, futureDecisions }: Projection) {
  return [decision, ...futureDecisions].flatMap(day => day.blocks);
}

function scheduleCandidate(engine: EngineInput, block: Placed, kind: CallCandidate["kind"], lead = ""): CallCandidate {
  const { taskId, title, start, end } = block;
  const minutes = String((end - start) / MINUTE);
  const task = engine.tasks.find(t => t.id === taskId);
  const first = task?.actions[0]?.id === block.actionId && block.part.index === 1;
  const speech = `${lead}${when(start, engine)}から${spokenTitle(title)}を${minutes}分。`
    + (task?.dueAt ? "この順なら締切に間に合う見込みやよ。" : "");
  return {
    id: crypto.randomUUID(), kind, taskId, speech, slot: { start, title, actionId: block.actionId },
    ...(first && kind !== "place" && kind !== "earlier" ? { effect: { taskId, startAt: new Date(start).toISOString() } } : {}),
  };
}

function feasible(trial: Trial) {
  return trial.resolves && !trial.shortageAfter && !trial.violations.length && !verifyDecision(trial.input, trial).length;
}

function alternative(engine: EngineInput, option: Alternative, trial: Trial): CallCandidate | undefined {
  const { kind, taskId } = option;
  const task = engine.tasks.find(t => t.id === taskId);
  if (!task || !feasible(trial)) return;
  const id = crypto.randomUUID();
  const name = spokenTitle(task.actions[0]?.title ?? "");
  const base = { id, kind, taskId };
  const blocks = slots(trial);
  switch (option.kind) {
    case "deadline": {
      const due = trial.input.tasks.find(t => t.id === taskId)?.dueAt;
      if (!due) return;
      const date = when(due, engine, "deadline");
      return { ...base, speech: `${name}の締切を${String(option.extendDays)}日延ばして${date}にできれば、収まる見込みやよ。`,
        ...(!task.teamLinked ? { effect: { taskId, dueAt: new Date(due).toISOString() } } : {}) };
    }
    case "move": {
      const moved = blocks.find(b => b.actionId === trial.actionId);
      if (!moved) return;
      const candidate = scheduleCandidate(engine, moved, kind);
      return { ...candidate, taskId, speech: `${spokenTitle(moved.title)}を${when(moved.start, engine)}に回すと、${name}が締切に間に合う見込みやよ。` };
    }
    case "earlier": {
      const first = blocks.find(b => b.taskId === taskId);
      if (!first) return;
      return scheduleCandidate(engine, first, kind, "今日にあと" + String(option.minutesToday) + "分移す案やよ。");
    }
    case "place": {
      const step = trial.input.targetToday?.step;
      const moved = step && trial.decision.blocks.find(b => b.taskId === taskId && b.actionId === step.actionId
        && step.start <= b.start && b.end <= step.end);
      if (!moved) return;
      const lead = placeChange(option.toPlace, option.minutesToday);
      return scheduleCandidate(engine, moved, kind, lead);
    }
    case "split": {
      const pieces = blocks.filter(b => b.actionId === trial.actionId);
      const step = pieces[0];
      if (!step) return;
      return { ...base, slot: { start: step.start, title: step.title, actionId: step.actionId },
        speech: `${spokenTitle(step.title)}を${String(pieces.length)}回に分けて、${when(step.start, engine)}から${String((step.end - step.start) / MINUTE)}分進めると間に合う見込みやよ。` };
    }
    case "scope":
      return { ...base, speech: `省ける工程を${String(option.dropIds.length)}件減らせれば、締切に間に合う見込みやよ。` };
    case "prep": {
      const action = trial.input.tasks.find(t => t.id === taskId)?.actions.find(a => a.id === trial.actionId);
      if (!action) return;
      return { ...base, speech: `${spokenTitle(action.title)}の下準備を頼んで、届いたら確認に${String(action.minutes)}分取る案やよ。` };
    }
    case "team":
      return { ...base, speech: `${name}の担当をチームで相談する案があるよ。まだ誰にも頼んでないよ。` };
  }
}

function focusOf({ engine, decision, futureDecisions }: CallProjection, target?: CallTarget): Pick<CheckedPlan, "focus" | "target" | "moved"> {
  if (!target) return { focus: "block" in decision.next ? decision.next.block.taskId : undefined };
  const risk = (taskId: string) => decision.outlooks.some(row => row.taskId === taskId && (row.outlook === "overdue"
    || row.outlook === "short" && row.shortageMinutes > 0));
  if ("taskId" in target) return risk(target.taskId) ? { focus: target.taskId, target } : {};
  const { actionId } = target;
  if (target.started !== false || engine.declined.some(d => d.actionId === actionId && d.until > engine.now)) return {};
  const current = decision.blocks.find(b => b.actionId === actionId && b.end > engine.now);
  if (current) return { focus: current.taskId, target };
  const task = engine.tasks.find(t => t.actions.some(a => a.id === actionId));
  if (task && risk(task.id)) return { focus: task.id, target: { taskId: task.id } };
  return { moved: futureDecisions.flatMap(day => day.blocks).find(b => b.actionId === actionId && b.start >= engine.now) };
}

export function checkedPlan(projection: CallProjection, requested?: CallTarget): CheckedPlan {
  const { engine, decision } = projection;
  const candidates: CallCandidate[] = [];
  if (verifyDecision(engine, projection).length) return { engine, candidates, verified: false };
  const { focus, target, moved } = focusOf(projection, requested);
  if (requested && !focus) return { engine, candidates, verified: true, moved };
  const blocks = slots(projection);
  const seen = new Set<string>();
  for (const block of blocks) {
    if (target && (block.taskId !== focus || "actionId" in target && target.actionId !== block.actionId)) continue;
    if (block.start < engine.now || seen.has(block.taskId)) continue;
    seen.add(block.taskId);
    const outlook = decision.outlooks.find(o => o.taskId === block.taskId);
    if (outlook && (outlook.outlook !== "ok" && outlook.outlook !== "tight"
      || outlook.shortageMinutes > 0 || blocks.filter(b => b.taskId === block.taskId)
        .reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0) < outlook.remainingMinutes)) continue;
    candidates.push(scheduleCandidate(engine, block, "start"));
    if (candidates.length === 8) break;
  }
  const alternatives = decision.alternatives.filter(item => item.resolves && !item.shortageAfter
    && (!target || "taskId" in target && item.taskId === focus && item.kind !== "move"));
  for (const option of alternatives.slice(0, 8)) {
    const candidate = alternative(engine, option, tryChange(engine, option));
    if (candidate) candidates.push(candidate);
  }
  return { engine, candidates, verified: true, focus, target };
}

export function refreshCandidate(plan: CheckedPlan, candidate: CallCandidate) {
  const { engine, target } = plan;
  if (!candidate.slot || candidate.slot.start >= engine.now) return candidate;
  const current = checkedPlan({ engine, ...projectSchedule(engine) }, target);
  return current.candidates.find(c => c.taskId === candidate.taskId && c.kind === candidate.kind
    && c.slot?.actionId === candidate.slot?.actionId) ?? candidate;
}

export function asksToPostpone(text: string, tasks: readonly { title: string }[]) {
  const value = compact(text).replace(/[。!]+$/u, "");
  if (/[?]|ない|ません|なかった|だった|たんだ|昨日|取り消|撤回|(?:締め?切り?|納期|期限)(?:を|は|が)/u.test(value)) return false;
  const day = value.match(dateWord)?.[0] ?? (value.includes("来週") ? "来週" : "");
  const time = /(?:午[前後]|朝|夜|深夜)?\d+(?:分後|時間後|時(?:半|\d+分)?|:\d{2})/u.exec(value)?.[0] ?? "";
  if (!day && !time) return false;
  const task = tasks.find(t => t.title && t.title !== "作業" && value.startsWith(compact(t.title)));
  const subject = task ? compact(task.title) : /^(?:それ|これ)/u.exec(value)?.[0];
  if (tasks.length !== 1 && !subject) return false;
  const request = subject ? value.slice(subject.length).replace(/^(?:を|は|だけ|[、,])/u, "") : value;
  if (!request.startsWith(day + time)) return false;
  const move = request.slice(day.length + time.length).replace(/(?:ね|よ|です|ください)$/u, "");
  return /^(?:に|まで)(?:(?:回|ずら|移|動か|延ば)(?:す|して|したい|します)|遅らせ(?:る|て|たい)|(?:変更|先送り|後回し|延期)?(?:する|して|したい|します))$/u.test(move)
    || /^(?:に|から)始め(?:る|て|たい|ます)$/u.test(move);
}

function deferredUntil(text: string, engine: EngineInput) {
  const { timeZone, now } = engine;
  const value = compact(text).replace(/(今週|来週)の/gu, "$1").replace(/十五分/gu, "15分");
  if (/毎週|毎日|隔週|じゃなく|ではなく|やっぱりなし|取り消|回さない|しないで|までに|ごろ|頃|時前|時過ぎ/u.test(value)) return;
  const calendar = localDate(now, timeZone);
  const today = beforeSleep(engine) ? engine.date : calendar;
  const dates = value.match(dateWord);
  const date = dates ? spokenDate(value, today) : calendar;
  if (!date || !z.iso.date().safeParse(date).success) return;
  const delay = /(?<!\d)(\d{1,3})(分|時間)後/u.exec(value);
  if (delay) return !dates && value.match(/\d+/gu)?.length === 1
    ? now + Number(delay[1]) * (delay[2] === "時間" ? 60 : 1) * MINUTE : undefined;
  const times = value.match(/(?<!\d)(?:午[前後]|朝|夜|深夜)?\d{1,2}(?:時(?!間)(?:半|\d{1,2}分)?|:\d{2})/gu);
  const extra = value.replace(dateWord, "").replace(times?.[0] ?? "", "");
  if (/\d|時|分|午前|午後|朝|夜|昼|夕|来週末|正午|半|[月火水木金土日]よう/u.test(extra) || value.includes("今夜")) return;
  if (times) {
    if (times.length !== 1) return;
    if (today !== calendar && date === today) {
      const at = clockOn(calendar, times[0], timeZone);
      return at && at < planDayStart(calendar, timeZone) ? at : undefined;
    }
    return clockOn(date, times[0], timeZone);
  }
  if (dates && date > today) return date === calendar ? planDayStart(date, timeZone) : atLocal(date, 0, timeZone);
  if (/今日(?:は|の分は)?(?:やめ|休|しない|やらな|見送)|先送|後回し/u.test(value)) return planDayStart(addDays(engine.date, 1), timeZone);
}

export function trialPlan(plan: CheckedPlan, taskRef: string, kind: z.infer<typeof trialKind>, text: string): TrialResult {
  const { engine, candidates } = plan;
  const task = engine.tasks.find((_, index) => taskRef === "t" + String(index + 1));
  if (!task || !plan.verified || (plan.target && task.id !== plan.focus)) return { outcome: "unknown" };
  const taskId = task.id;
  const actionId = plan.target && "actionId" in plan.target ? plan.target.actionId : undefined;
  const until = kind === "postpone" ? deferredUntil(text, engine) : undefined;
  if (kind === "postpone" && (!until || until <= engine.now)) return { outcome: "unknown" };
  const tomorrow = planDayStart(addDays(engine.date, 1), engine.timeZone);
  if (actionId && until && until > tomorrow && task.actions.length > 1) return { outcome: "unknown" };
  const input = until && until > tomorrow ? { ...engine, tasks: engine.tasks.map(t => t === task
    ? { ...t, notBefore: Math.max(t.notBefore ?? 0, until) } : t) } : engine;
  const trial = tryChange(input, kind === "postpone" ? { kind: "decline", taskId, actionId, until: Math.min(until ?? tomorrow, tomorrow) }
    : { kind, taskId });
  if (trial.violations.some(v => v.kind === "invalid_change")) return { outcome: "unknown" };
  if (feasible(trial)) {
    const first = slots(trial).find(b => b.taskId === taskId && (!actionId || b.actionId === actionId));
    const candidate = kind === "postpone" ? first && scheduleCandidate(engine, first, kind)
      : alternative(engine, { kind, taskId, resolves: true, shortageAfter: 0 }, trial);
    if (candidate) return { outcome: "fits", candidate };
  }
  const row = trial.decision.outlooks.find(o => o.taskId === taskId);
  if (!row || row.outlook === "unknown" || !trial.shortageAfter) return { outcome: "unknown" };
  const reason = deadlineWindow(row, engine.now) ?? `その案だと、締切までに${String(trial.shortageAfter)}分足りない見込みやよ。`;
  const safe = candidates.find(c => c.taskId === taskId && c.kind !== "deadline" && c.kind !== "team");
  const candidate = safe ?? candidates.find(c => c.taskId === taskId);
  return { outcome: "short", reason, candidate: candidate && refreshCandidate(plan, candidate) };
}
