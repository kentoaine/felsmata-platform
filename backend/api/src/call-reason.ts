import {
  calendarDaysBetween, durationJa, FOCUS_MS, localDate, localMinuteOfDay, STEP_MINUTES, type Block,
} from "@felsmata/rhythm";
import type { CallContextInput } from "./call-context";
import { suitableMemory } from "./life-context";
import type { PlanningTask } from "./models";
import { knownActionCount, minutesForActions, type taskActions, titleKey } from "./task-actions";

type OpenTask = { task: PlanningTask; actions: ReturnType<typeof taskActions> };
type ReasonInput = Pick<CallContextInput, "now" | "timeZone" | "plan" | "agreements" | "deadlineRisks" | "tomorrowStart">;

interface Slot { start: number; minutes: number }
interface Subject {
  taskId: string;
  title: string;
  today?: Slot;
  tomorrow?: Slot;
}
interface WorkLeft { daysUntilDue: number | null; remainingMinutes: number | null }

export type CallReason =
  | (Subject & { kind: "result"; plannedAt: number; plannedMinutes: number; actualMinutes: number; finished: boolean })
  | (Subject & WorkLeft & { kind: "shortage"; shortageMinutes: number })
  | (Subject & WorkLeft & { kind: "today"; today: Slot })
  | { kind: "empty"; taskId?: string; title?: string; hasDeadline: boolean; agreedAt?: number };

export function chooseCallReason(input: ReasonInput, open: OpenTask[], work: Block[]): CallReason {
  const { plan, timeZone } = input;
  const now = Date.parse(input.now);
  const date = localDate(now, timeZone);
  const tomorrow = Date.parse(input.tomorrowStart ?? "");
  const tasks = new Map(open.map(item => [item.task.id, item]));
  const blocks = work.filter(b => b.kind === "focus" && b.start >= now && b.end > b.start && b.taskId && tasks.has(b.taskId));
  const subject = (task: PlanningTask) => {
    const block = blocks.find(b => b.taskId === task.id);
    const due = task.due_at ? Date.parse(task.due_at) : Infinity;
    const agreed = task.planned_at && Date.parse(task.planned_at) >= now;
    return {
      taskId: task.id, title: task.title,
      today: block && { start: block.start, minutes: (block.end - block.start) / 60_000 },
      tomorrow: !agreed && tomorrow > now && tomorrow + FOCUS_MS <= due
        && calendarDaysBetween(plan.date, localDate(tomorrow, timeZone)) === 1 && (!block || tomorrow >= block.end)
        ? { start: tomorrow, minutes: STEP_MINUTES } : undefined,
    };
  };
  const past = (input.agreements ?? []).filter(a => a.plannedAt < now)
    .sort((a, b) => b.plannedAt - a.plannedAt || a.taskId.localeCompare(b.taskId, "en"));
  const result = past.find(a => a.focus);
  if (result?.focus) {
    const task = !result.finished && tasks.get(result.taskId)?.task;
    const target = task ? subject(task) : { taskId: result.taskId, title: result.title };
    return { ...target, kind: "result", plannedAt: result.plannedAt, ...result.focus, finished: result.finished };
  }

  const spread = new Map(plan.spread?.map(item => [item.taskId, item]));
  const left = ({ task, actions }: OpenTask): WorkLeft => ({
    daysUntilDue: task.due_at ? calendarDaysBetween(date, localDate(Date.parse(task.due_at), timeZone)) : null,
    remainingMinutes: knownActionCount(task, actions) ? spread.get(task.id)?.remainingMinutes ?? minutesForActions(actions.length) : null,
  });
  const dated = open.flatMap(item => item.task.due_at ? [{ ...item, due: Date.parse(item.task.due_at) }] : [])
    .sort((a, b) => a.due - b.due || a.task.id.localeCompare(b.task.id, "en"));
  if (!past.length && input.agreements !== null) {
    const shortages = new Map(input.deadlineRisks?.map(r => [r.taskId, r.shortageMinutes]));
    for (const item of dated) {
      const { task, actions } = item;
      const row = spread.get(task.id);
      if (item.due <= now || row?.horizonComplete === false || !knownActionCount(task, actions)) continue;
      const shortage = row?.unplacedMinutes ?? shortages.get(task.id);
      if (shortage && shortage > 0) return { ...subject(task), ...left(item), kind: "shortage", shortageMinutes: shortage };
    }
  }
  const first = tasks.get(blocks[0]?.taskId ?? "");
  if (first) {
    const target = subject(first.task);
    if (target.today) return { ...target, ...left(first), kind: "today", today: target.today };
  }
  const task = (dated[0] ?? open[0])?.task;
  const at = Date.parse(task?.planned_at ?? "");
  return { kind: "empty", taskId: task?.id, title: task?.title, hasDeadline: !!task?.due_at, agreedAt: at > now ? at : undefined };
}

export function safeTaskTitle(title: string) {
  return suitableMemory(title) && !/余裕|点数/u.test(title) ? title : "タスク";
}

function spokenTitle(title: string) {
  const clean = titleKey(safeTaskTitle(title)).replace(/[。!?「」『』\p{Cc}\p{Cf}]/gu, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= 20) return clean || "タスク";
  const prefix = chars.slice(0, 20).join("");
  return prefix.replace(/^(.{8,})[、・, /].*$/u, "$1").trimEnd();
}

function duration(minutes: number) {
  return durationJa(minutes).replace("時間30分", "時間半");
}

function amount(minutes: number) {
  return duration(minutes) + (minutes >= 60 ? "ぶん" : "");
}

function time(at: number, timeZone: string) {
  const minute = localMinuteOfDay(at, timeZone);
  return `${String(Math.floor(minute / 60))}時${minute % 60 ? `${String(minute % 60)}分` : ""}`;
}

export function nextDayLabel(input: ReasonInput) {
  return localDate(Date.parse(input.now), input.timeZone) === input.plan.date ? "明日" : "起きたあと";
}

export function describeReason(reason: CallReason, input: ReasonInput, guard: "later" | "place" | undefined) {
  const { timeZone } = input;
  const date = localDate(Date.parse(input.now), timeZone);
  const name = reason.title ? `「${spokenTitle(reason.title)}」` : "";
  const when = (at: number) => {
    const days = calendarDaysBetween(date, localDate(at, timeZone));
    const day = days === 0 ? "今日" : days === -1 ? "昨日" : days === 1 ? "明日"
      : new Intl.DateTimeFormat("ja-JP", { timeZone, month: "long", day: "numeric" }).format(at) + "の";
    return day + time(at, timeZone);
  };
  if (reason.kind === "empty") {
    const nextDay = nextDayLabel(input);
    const fact = reason.hasDeadline ? "今日の案に置ける作業はないで" : "締切のあるタスクはまだないで";
    const question = reason.agreedAt ? `${name}は決めてた${when(reason.agreedAt)}からでええ？`
      : name ? `${name}は${nextDay}の候補にしよか？` : "今日中に済ませる用事で、カレンダーにないもんはある？";
    const decision = reason.agreedAt ? `${name}の合意済みの開始は${when(reason.agreedAt)}。`
      : name ? `${name}を${nextDay}の候補にするか確かめる。` : "今日中の未登録の予定だけ確かめる。";
    return { fact, question, decision };
  }
  const slot = (s: Slot) => `${when(s.start)}から${duration(s.minutes)}`;
  const today = !guard && reason.today && slot(reason.today);
  const tomorrow = !guard && reason.tomorrow && slot(reason.tomorrow);
  let fact: string;
  if (reason.kind === "result") {
    const actual = reason.actualMinutes > 0 && reason.actualMinutes < 1 ? "1分未満" : duration(Math.round(reason.actualMinutes));
    fact = `${when(reason.plannedAt)}の${name}は${duration(reason.plannedMinutes)}の予定で、集中の記録は${actual}やったで`;
  } else {
    const days = reason.daysUntilDue;
    const due = days === null ? "" : days < 0 ? `締切から${String(-days)}日` : days === 0 ? "今日が締切" : `締切まであと${String(days)}日`;
    const left = reason.remainingMinutes ? `残り${amount(reason.remainingMinutes)}` : "";
    const details = [due, left].filter(Boolean).join("、");
    if (reason.kind === "shortage") {
      fact = `${name}は${details}のうち${amount(reason.shortageMinutes)}が空きに入らへんで`;
    } else if (!details && today && !tomorrow) {
      return { fact: `${name}は${today}の案やで`, question: "この時間に始めてええ？", decision: "この開始時刻の合意を確かめる。" };
    } else {
      fact = details ? `${name}は${details}やで` : `${name}は今日の案に入ってるで`;
    }
  }
  if (reason.kind === "result" && reason.finished) {
    return { fact, question: "この作業、思ってたより重かった？", decision: "終えた作業の重さだけを確かめる。" };
  }
  if (guard === "place") {
    return { fact, question: `${name}を進める場所、先に確かめてええ？`, decision: "作業を提案する前に場所を確かめる。" };
  }
  if (today && tomorrow) {
    const options = `${today}か、${tomorrow}`;
    return { fact, question: `${options}か、どっちにする？`, decision: `開始候補は${options}。` };
  }
  const one = today || tomorrow;
  if (one) return { fact, question: `${one}、始めてええ？`, decision: `開始候補は${one}。` };
  return { fact, question: "次に作業できる時間を一緒に決めよか？", decision: "次に作業できる時刻を相談する。" };
}
