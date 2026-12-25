import type { DayDecision, EngineInput, Placed } from "@felsmata/rhythm";
import { callPrivacyFilter, type CallContextInput, type CallVariables } from "./call-context";
import { type EarlierPlacement, type ShortCallKind, summarizeCall } from "./call-brain-context";
import { checkedPlan, type CheckedPlan } from "./call-brain-plan";
import type { CallProjection } from "./day-plan";
import { activeMemory } from "./memory-matching";
import type { CallKind } from "./models";
import { canQuoteTask } from "./question-text";
import { canSendToSarashina } from "./sarashina";

export interface PreparedCall {
  kind: CallKind;
  short?: ShortCallKind;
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
  plan?: Omit<CheckedPlan, "engine">;
  timeZone?: string;
};

export function turnContext(call: CallSession): TurnContext {
  const { kind, short, summary, opening, known, plan, tasks, startedAt, expiresAt } = call;
  return {
    kind, short, summary, opening, known, tasks, startedAt, expiresAt, timeZone: plan?.engine.timeZone,
    plan: plan && { candidates: plan.candidates, focus: plan.focus, verified: plan.verified },
  };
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

export function prepareCall(input: CallContextInput, args: {
  opening: string; short?: ShortCallKind; source?: CallProjection; history?: EarlierPlacement[]; custom: boolean;
}): PreparedCall {
  const { kind, known } = input;
  const { short, custom, source } = args;
  const withoutNames = callPrivacyFilter(input);
  const safe = (text: string) => withoutNames(text) && canSendToSarashina(text) && canQuoteTask(text);
  const title = (text: string) => safe(text) ? text : "作業";
  const history = args.history?.map(row => ({ ...row, step: row.step && { title: title(row.step.title) } }));
  const projection = source && safeProjection(source, title);
  const plan = projection && (custom || short === "at_risk") ? checkedPlan(projection) : undefined;
  if (plan?.verified && projection) {
    const { next, outlooks } = projection.decision;
    if (short === "at_risk") plan.focus = outlooks.find(o => o.outlook === "short" || o.outlook === "overdue")?.taskId;
    if (short === "before_event") {
      const start = Math.min(...input.plan.events.filter(e => !e.noTaskOnly).map(e => Date.parse(e.start)).filter(at => at > plan.engine.now));
      if (!Number.isFinite(start) || !("block" in next) || next.block.end > start) plan.focus = undefined;
    }
  }
  const summary = summarizeCall({ kind, shortCallKind: short, events: input.plan.events, projection, history, plan });
  const opening = short ? summary : kind === "evening" ? summary + "この先、調整したいところはある？"
    : custom && kind !== "manual" ? summary + "ここから何か変えたい？" : args.opening;
  const memories = custom && !short && known ? [...known.way, ...known.fact] : [];
  const approved = memories.filter(row => row.confirmed_at && activeMemory(row) && safe(row.body) && row.body.length <= 400).map(row => row.body);
  const tasks = new Map(input.tasks.map(task => [task.id, task]));
  return {
    kind, short, summary, opening, known: [...new Set(approved)].slice(0, 64), plan,
    tasks: plan?.engine.tasks.map(({ id }) => {
      const task = tasks.get(id);
      return { id, title: task ? title(task.title) : "作業", updated: task?.updated_at };
    }) ?? [],
  };
}

export function voiceVariables(variables: CallVariables, prepared: PreparedCall, custom: boolean) {
  const { opening, summary, short, kind } = prepared;
  const extra = { opening_line: opening, short_call_kind: short ?? "", verified_plan_summary: summary };
  if (custom) return extra;
  const goal = short ? "短い電話。最初の用件と次の一歩だけで、30〜45秒で別れの一言を伝えて終える。"
    : kind === "evening" ? "最初に伝えた予定と完了、残り、明日以降の順番について、調整したい点だけを確かめる。" : "";
  return { ...variables, ...extra, call_goal: (goal || variables.call_goal)
    + "既知のことを聞き直さない。新しい時刻や分数を作らない。締切を割る見通しなら伝え、新しい案は通話後に確認する。体調の原因や対処を断定しない。" };
}

export function preparedContext(call: Pick<PreparedCall, "kind" | "summary" | "known" | "tasks"> & Pick<TurnContext, "plan">) {
  const { kind, summary, plan, known, tasks } = call;
  const taskRefs = new Map(tasks.map(({ id }, i) => [id, "t" + String(i + 1)]));
  const relevant = new Set(plan?.candidates.flatMap(c => c.taskId));
  if (plan?.focus) relevant.add(plan.focus);
  const candidates = plan?.candidates.map(({ id, taskId, kind }) => ({ candidateId: id, task: taskRefs.get(taskId), kind })) ?? [];
  return JSON.stringify({
    kind, summary, focus: plan?.focus && taskRefs.get(plan.focus),
    tasks: tasks.flatMap(({ id, title }, i) => relevant.has(id) || i < 20 ? [{ task: taskRefs.get(id), title }] : []),
    candidates, もう知っていること: known.slice(0, 8),
  });
}
