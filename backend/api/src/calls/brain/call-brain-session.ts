import type { DayDecision, EngineInput, Placed } from "@felsmata/rhythm";
import { AI_CONSENT_VERSION, hasAIConsent } from "../../ai/ai-consent";
import { callPrivacyFilter, type CallContextInput, type CallVariables } from "../call-context";
import { beforeEvent, type EarlierPlacement, type ShortCallKind, summarizeCall } from "./call-brain-context";
import { checkedPlan, type CallTarget, type CheckedPlan } from "./call-brain-plan";
import type { CallProjection } from "../../planning/day-plan";
import { MINUTE } from "../../planning/day-projection";
import { activeMemory } from "../../memory/memory-matching";
import type { CallKind } from "../../models";
import { canQuoteTask } from "../../planning/question-text";
import { canSendToSarashina } from "../../ai/sarashina";

export interface PreparedCall {
  kind: CallKind;
  consentVersion?: string;
  short?: ShortCallKind;
  topic?: "matched" | "resolved" | "inactive";
  summary: string;
  opening: string;
  known: string[];
  plan?: CheckedPlan;
  tasks: { id: string; title: string; updated?: string }[];
}
export interface CallSession extends PreparedCall {
  userId: string;
  callId: string;
  startedAt: number;
  expiresAt: number;
}
export type TurnContext = Omit<CallSession, "plan" | "userId" | "callId"> & {
  firstReplyAt?: number;
  declinedAt?: number;
  actionTitles?: string[];
  planNow?: number;
  plan?: Omit<CheckedPlan, "engine">;
  timeZone?: string;
};

export function turnContext(call: CallSession): TurnContext {
  const { kind, short, topic, summary, opening, known, plan, tasks, startedAt, expiresAt } = call;
  const target = plan?.target;
  const actionTitles = plan?.engine.tasks.flatMap(task => {
    if (target && task.id !== plan.focus) return [];
    return task.actions.filter(a => !target || !("actionId" in target) || target.actionId === a.id).map(a => a.title);
  });
  return {
    kind, short, topic, summary, opening, known, tasks, startedAt, expiresAt, consentVersion: call.consentVersion,
    timeZone: plan?.engine.timeZone, planNow: plan?.engine.now, actionTitles,
    plan: plan && { candidates: plan.candidates, focus: plan.focus, verified: plan.verified, target: plan.target },
  };
}

export function currentPlanTime(call: TurnContext) {
  const elapsed = Math.max(0, Date.now() - call.startedAt);
  return Math.floor(((call.planNow ?? call.startedAt) + elapsed) / MINUTE) * MINUTE;
}

function safeProjection(source: CallProjection, title: (text: string) => string): CallProjection {
  const { engine } = source;
  const cleanBlock = (b: Placed) => ({ ...b, title: title(b.title) });
  const cleanDecision = (d: DayDecision) => ({
    ...d, blocks: d.blocks.map(cleanBlock), next: "block" in d.next ? { ...d.next, block: cleanBlock(d.next.block) } : d.next,
  });
  const days: EngineInput["days"] = engine.days.map(({ date, free, freeMinutes, windDown, bedtime, dayStart, agreed, times, capacity }) => {
    const { version, time, cognitive, physical, basis, missing, source, uncertainty } = capacity;
    return { date, free, freeMinutes, windDown, bedtime, dayStart, agreed, times,
      capacity: { version, time, cognitive, physical, basis, missing, source, uncertainty } };
  });
  const tasks = engine.tasks.map(t => ({ ...t, actions: t.actions.map(a => ({ ...a, title: title(a.title) })) }));
  return {
    engine: { ...engine, days, tasks },
    decision: cleanDecision(source.decision), futureDecisions: source.futureDecisions.map(cleanDecision),
  };
}

function topicFor(input: CallContextInput, target?: CallTarget, checked?: CheckedPlan): PreparedCall["topic"] {
  if (!target) return;
  if ("actionId" in target) {
    const { actionId, started } = target;
    const declined = (checked?.engine.declined ?? []).some(d => d.actionId === actionId && d.until > Date.parse(input.now));
    const done = input.tasks.some(t => (t.fm_task_nodes ?? t.fm_task_steps).some(a => a.id === actionId && a.done_at));
    if (started || declined || done) return "resolved";
  }
  return checked?.focus ? "matched" : "inactive";
}

export function prepareCall(input: CallContextInput, args: {
  opening: string; short?: ShortCallKind; source?: CallProjection; history?: EarlierPlacement[]; custom: boolean; target?: CallTarget;
}): PreparedCall {
  const { kind, known } = input;
  const { custom, source, target } = args;
  const withoutNames = callPrivacyFilter(input);
  const safe = (text: string) => withoutNames(text) && canSendToSarashina(text) && canQuoteTask(text);
  const title = (text: string) => safe(text) ? text : "作業";
  const history = args.history?.map(row => ({ ...row, step: row.step && { title: title(row.step.title) } }));
  const projection = source && safeProjection(source, title);
  const checked = projection && (custom || args.short === "at_risk" || target) ? checkedPlan(projection, target) : undefined;
  const short = checked?.target && "taskId" in checked.target ? "at_risk" : args.short;
  const topic = topicFor(input, target, checked);
  const inactive = topic === "inactive" ? checked?.moved ?? "unknown" : topic === "resolved" ? topic : undefined;
  const plan = inactive ? undefined : checked;
  if (!target && plan?.verified && projection) {
    const { outlooks } = projection.decision;
    if (short === "at_risk") plan.focus = outlooks.find(o => o.outlook === "short" || o.outlook === "overdue")?.taskId;
    if (short === "before_event") plan.focus = beforeEvent(input.plan.events, projection)?.item?.taskId;
  }
  const summary = summarizeCall({ kind, shortCallKind: short, events: input.plan.events, projection, history, plan, inactive });
  const opening = short ? summary : kind === "evening" ? summary + "この先、調整したいところはある？"
    : custom && kind !== "manual" ? summary + "ここから何か変えたい？" : args.opening;
  const memories = custom && !short && known ? [...known.way, ...known.fact] : [];
  const approved = memories.filter(row => row.confirmed_at && activeMemory(row) && safe(row.body) && row.body.length <= 400).map(row => row.body);
  const tasks = new Map(input.tasks.map(task => [task.id, task]));
  return {
    kind, short, topic, summary, opening, known: [...new Set(approved)].slice(0, 64), plan,
    consentVersion: custom && hasAIConsent(input.profile) ? AI_CONSENT_VERSION : undefined,
    tasks: plan?.engine.tasks.map(({ id }) => {
      const task = tasks.get(id);
      return { id, title: task && (!target || id === plan.focus) ? title(task.title) : "作業", updated: task?.updated_at };
    }) ?? [],
  };
}

export function voiceVariables(variables: CallVariables, prepared: PreparedCall, custom: boolean) {
  const { opening, summary, short, kind } = prepared;
  const extra = { opening_line: opening, short_call_kind: short ?? "", verified_plan_summary: summary };
  if (custom) return extra;
  if (prepared.topic) {
    const risk = prepared.topic === "matched" && short === "at_risk";
    const goal = prepared.topic === "matched"
      ? (risk ? "この締切と検査済みの案だけを確認する。" : "最初の用件だけを確認する。") + "別の行動や締切に切り替えない。新しい時刻や分数を作らない。"
      : (prepared.topic === "resolved" ? "用件は解消済み。" : "") + "新しく促さない。本人が話し始めたときだけ聞き、話がなければ短く別れを告げる。";
    return {
      ...Object.fromEntries(Object.keys(variables).map(key => [key, "なし"])), ...extra,
      user_name: "", call_kind: variables.call_kind, question_options: "[]", proposed_plan: summary,
      deadline_risk: risk ? summary : "なし",
      call_goal: goal + "体調の原因や対処を断定しない。30〜45秒で終える。",
    };
  }
  const goal = short ? "短い電話。最初の用件と次の一歩だけで、30〜45秒で別れの一言を伝えて終える。"
    : kind === "evening" ? "最初に伝えた予定と完了、残り、明日以降の順番について、調整したい点だけを確かめる。" : "";
  return { ...variables, ...extra, call_goal: (goal || variables.call_goal)
    + "既知のことを聞き直さない。新しい時刻や分数を作らない。締切を割る見通しなら伝え、新しい案は通話後に確認する。体調の原因や対処を断定しない。" };
}

type CallContext = Pick<TurnContext, "kind" | "summary" | "known" | "tasks" | "plan">;

function modelContext(call: CallContext) {
  const { kind, summary, plan, known, tasks } = call;
  const taskRefs = new Map(tasks.map(({ id }, i) => [id, "t" + String(i + 1)]));
  const relevant = new Set(plan?.candidates.flatMap(c => c.taskId));
  if (plan?.focus) relevant.add(plan.focus);
  const candidates = plan?.candidates.map(({ id, taskId, kind }) => ({ candidateId: id, task: taskRefs.get(taskId), kind })) ?? [];
  return {
    kind, summary, focus: plan?.focus && taskRefs.get(plan.focus),
    tasks: tasks.flatMap(({ id, title }, i) => relevant.has(id) || i < 20 ? [{ task: taskRefs.get(id), title }] : []),
    candidates, もう知っていること: known.slice(0, 8),
  };
}

export function preparedContext(call: CallContext) {
  return JSON.stringify(modelContext(call));
}

export function contextSources(call: CallContext) {
  const { summary, tasks, もう知っていること: known } = modelContext(call);
  return [...tasks.map(t => t.title), ...known, ...summary.match(/「[^」]+」/gu) ?? []];
}
