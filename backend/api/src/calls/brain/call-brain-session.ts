import type { DayDecision, EngineInput, Placed } from "@felsmata/rhythm";
import { grantedAIVersion } from "../../ai/ai-consent";
import type { CallContextInput, CallVariables } from "../call-context";
import { buildCallBrief, type BriefInput, type CallBrief } from "../brief/call-brief";
import { briefMaterial, safeForCall } from "../brief/material";
import { verifiedProjection } from "../brief/offers";
import { beforeEvent, type EarlierPlacement, type ShortCallKind, summarizeCall } from "./call-brain-context";
import { checkedPlan, type CallTarget, type CheckedPlan } from "./call-brain-plan";
import type { CallProjection } from "../../planning/day-plan";
import { MINUTE } from "../../planning/day-projection";
import { activeMemory } from "../../memory/memory-matching";
import type { CallKind } from "../../models";

export interface PreparedCall {
  kind: CallKind;
  consentVersion?: string;
  short?: ShortCallKind;
  consultation?: boolean;
  topic?: "matched" | "resolved" | "inactive";
  summary: string;
  opening: string;
  known: string[];
  plan?: CheckedPlan;
  tasks: { id: string; title: string; updated?: string; startNote?: string }[];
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
  singleQuestion?: string; short?: ShortCallKind; source?: CallProjection; history?: EarlierPlacement[]; custom: boolean; target?: CallTarget;
  consultation?: boolean;
}): { prepared: PreparedCall; brief: CallBrief; material: BriefInput } {
  const { kind, known } = input;
  const { custom, source, target, consultation } = args;
  const safe = safeForCall(input);
  const title = (text: string) => safe(text) ? text : "作業";
  const history = args.history?.map(row => ({ ...row, step: row.step && { title: title(row.step.title) } }));
  const clean = source && safeProjection(source, title);
  const projection = !custom && kind === "evening" ? verifiedProjection(clean, true) : clean;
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
  const sourceInput = custom ? { ...input, personalFacts: [], eventTitles: [], subjects: [], tasks: input.tasks.filter(t => t.status === "open") } : input;
  const material = briefMaterial(sourceInput, {
    projection, history, short, inactive, singleQuestion: args.singleQuestion,
    focus: target ? plan?.focus : undefined,
    actionId: plan?.target && "actionId" in plan.target ? plan.target.actionId : undefined,
  });
  if (consultation) material.background.push("本人が始めた相談");
  const brief = buildCallBrief(material);
  const memories = custom && !short && known ? [...known.way, ...known.fact] : [];
  const approved = memories.filter(row => row.confirmed_at && activeMemory(row) && safe(row.body) && row.body.length <= 400).map(row => row.body);
  if (custom && material.progressNote) approved.unshift(material.progressNote);
  const tasks = new Map(input.tasks.map(task => [task.id, task]));
  const starts = new Map(material.tasks.map(task => [task.id, task.startNote]));
  const prepared: PreparedCall = {
    kind, short, consultation, topic, summary, opening: brief.opening, known: [...new Set(approved)].slice(0, 64), plan,
    consentVersion: custom ? grantedAIVersion(input.profile) : undefined,
    tasks: plan?.engine.tasks.map(({ id }) => {
      const task = tasks.get(id);
      const startNote = plan.verified && !short ? starts.get(id) : undefined;
      return { id, title: task && (!target || id === plan.focus) ? title(task.title) : "作業", updated: task?.updated_at, startNote };
    }) ?? [],
  };
  return { prepared, brief, material };
}

export function voiceVariables(variables: CallVariables, prepared: PreparedCall, custom: boolean) {
  const extra = { short_call_kind: prepared.short ?? "", verified_plan_summary: prepared.summary };
  if (custom) return { ...extra, opening_line: variables.opening_line };
  if (!prepared.topic) return { ...variables, ...extra };
  return {
    ...Object.fromEntries(Object.keys(variables).map(key => [key, "なし"])), ...extra,
    opening_line: variables.opening_line, call_brief: variables.call_brief, call_goal: variables.call_goal,
    user_name: "", call_kind: variables.call_kind, question_options: "[]", proposed_plan: prepared.summary,
    deadline_risk: prepared.topic === "matched" && prepared.short === "at_risk" ? prepared.summary : "なし",
  };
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
    tasks: tasks.flatMap(({ id, title, startNote }, i) => relevant.has(id) || i < 20 ? [{ task: taskRefs.get(id), title, startNote }] : []),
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
