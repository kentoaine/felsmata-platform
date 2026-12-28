import {
  addDays, atLocal, demandForLoad, firstReadyAction, planDayStart, projectWork, tryChange, verifyDecision, withoutInterval,
  type ActionWork, type EngineInput, type EngineTask, type FreeWindow,
} from "@felsmata/rhythm";
import { z } from "zod";
import { MINUTE } from "../../planning/day-projection";
import type { CallOffer } from "../call-offers";
import type { BriefInput, BriefTask } from "./call-brief";
import { offerFor, verifiedProjection, type CallEvent } from "./offers";

const task = z.string().regex(/^t[1-9]\d{0,5}$/u);
const instant = z.iso.datetime({ offset: true }).transform(Date.parse);
const interval = z.strictObject({ start: instant, end: instant }).refine(r => r.start < r.end);
const busy = interval.array().max(12).default([]);
export const toolRequest = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("task_detail"), task }),
  z.strictObject({
    name: z.literal("find_times"), task, busy, day: z.enum(["today", "tomorrow"]).default("today"),
    period: z.enum(["any", "morning", "afternoon", "evening"]).default("any"),
    after: instant.optional(), smallStep: z.boolean().default(false),
  }),
  z.strictObject({
    name: z.literal("check_change"), task, busy,
    change: z.enum(["postpone", "stop_today"]), until: instant.optional(),
  }).refine(r => (r.change === "postpone") === (r.until !== undefined)),
]);
export type ToolRequest = z.infer<typeof toolRequest>;
type FindTimes = Extract<ToolRequest, { name: "find_times" }>;
type CheckChange = Extract<ToolRequest, { name: "check_change" }>;

export interface ToolMaterial {
  engine?: EngineInput;
  tasks: BriefTask[];
  events: CallEvent[];
  evening: boolean;
  actionId?: string;
  before?: number;
}

export function toolMaterial(input: BriefInput): ToolMaterial {
  const evening = input.kind === "evening";
  const plan = verifiedProjection(input.projection, evening);
  return {
    engine: plan?.engine, tasks: input.tasks, events: input.events, evening, actionId: input.actionId,
    before: input.short === "before_event" ? input.events.find(e => e.start > input.now)?.start : undefined,
  };
}

export function detail(subject: BriefTask) {
  const { ref, title, status, project, goal, deliverable, preparation, dueAt, noDeadlineConfirmed, progressNote } = subject;
  const actions = subject.actions.map(({ title, parent, doneWhen, preparation, progress }) =>
    ({ title, parent, doneWhen, preparation, progress }));
  return { task: ref, title, status, project, goal, deliverable, preparation, dueAt, noDeadlineConfirmed, progressNote, actions };
}

export function withCalendar(engine: EngineInput, elapsed: number, busy: FreeWindow[]): EngineInput {
  const now = engine.now + Math.floor(Math.max(0, elapsed) / MINUTE) * MINUTE;
  const days = engine.days.map(day => {
    const free = busy.reduce(withoutInterval, day.free);
    const freeMinutes = free.reduce((sum, w) => sum + (w.end - w.start) / MINUTE, 0);
    return { ...day, free, freeMinutes };
  });
  return { ...engine, now, days };
}

const SMALL_STEP = { min: 15, max: 25 };

export function smallMinutes({ minutes, splittable }: Pick<ActionWork, "minutes" | "splittable">) {
  if (minutes <= SMALL_STEP.max) return minutes;
  return splittable ? SMALL_STEP.min : undefined;
}

function smallWork(task: EngineTask, action: ActionWork) {
  const minutes = smallMinutes(action);
  if (minutes === undefined) return;
  if (minutes === action.minutes) return task;
  const rest = { ...action, id: action.id + "-rest", after: [action.id], minutes: action.minutes - minutes, continued: true };
  const actions = task.actions.flatMap((a): ActionWork[] => {
    if (a.id === action.id) return [{ ...action, minutes, splittable: false }, rest];
    return [{ ...a, after: a.after?.map(id => id === action.id ? rest.id : id) }];
  });
  return { ...task, actions };
}

function outline(subject: BriefTask): EngineTask {
  const action: ActionWork = {
    taskId: subject.id, id: subject.id, goalId: null, skippable: false, title: subject.title,
    order: 0, minutes: 20, minutesSource: "default", demand: demandForLoad("normal"),
    splittable: false, aiAssist: "none", place: null,
  };
  return { id: subject.id, dueAt: subject.dueAt ? Date.parse(subject.dueAt) : null, actions: [action] };
}

function searchWindow(engine: EngineInput, request: FindTimes) {
  const day = engine.days[request.day === "today" ? 0 : 1];
  if (!day || (request.day === "tomorrow" && !engine.calendarChecked)) return;
  const at = (hour: number) => atLocal(day.date, hour * 60, engine.timeZone);
  const from = request.period === "evening" ? at(18) : request.period === "afternoon" ? at(12) : day.dayStart;
  const to = request.period === "morning" ? at(12) : request.period === "afternoon" ? at(18) : day.windDown;
  return { start: Math.max(engine.now, from, request.after ?? 0), end: Math.min(to, day.windDown) };
}

export function findTimes(material: ToolMaterial, engine: EngineInput, subject: BriefTask, request: FindTimes,
  busy: FreeWindow[], signal: AbortSignal): CallOffer[] {
  if (subject.status !== "open" || subject.started || (subject.paused && request.day === "today")) return [];
  if (material.evening && request.day === "today") return [];
  const window = searchWindow(engine, request);
  if (!window) return [];
  const original = engine.tasks.find(t => t.id === subject.id);
  const work = original ?? (request.smallStep && subject.needsOutline ? outline(subject) : undefined);
  const action = work && firstReadyAction(work);
  if (!work || !action || (material.actionId && material.actionId !== action.id)) return [];
  const revised = request.smallStep ? smallWork(work, action) : work;
  if (!revised) return [];
  const keep = (a: { actionId: string }) => a.actionId !== action.id;
  const agreed = engine.agreed.filter(keep);
  const days = engine.days.map(d => d.agreed ? { ...d, agreed: d.agreed.filter(keep) } : d);
  const reserved = [agreed, ...days.map(day => day.agreed ?? [])].flat();
  const events = [...material.events, ...busy];
  const found: CallOffer[] = [];
  const until = Math.min(window.end, material.before ?? Infinity);
  let from = window.start;
  for (let i = 0; i < 3 && from < until; i++) {
    signal.throwIfAborted();
    const next = { ...revised, notBefore: from };
    const tasks = original ? engine.tasks.map(t => t === original ? next : t) : [...engine.tasks, next];
    const trial = { ...engine, tasks, days, agreed };
    const projection = projectWork(trial);
    if (verifyDecision(trial, projection).length) break;
    const day = request.day === "today" ? projection.decision : projection.futureDecisions[0];
    const block = day?.blocks.find(b => b.taskId === work.id && b.actionId === action.id && b.part.index === 1);
    if (!block || block.start < from || block.end > until) break;
    if (reserved.some(c => c.start < block.end && block.start < c.start + c.minutes * MINUTE)) break;
    const id = [subject.ref, block.start, (block.end - block.start) / MINUTE, busy.length].join("-");
    const offer = offerFor(block, trial, "tool", id, events);
    if (offer && (!request.smallStep || (offer.minutes >= Math.min(action.minutes, SMALL_STEP.min) && offer.minutes <= SMALL_STEP.max))) {
      if (!original) delete offer.actionId;
      found.push(offer);
    }
    from = Math.max(block.end, block.start + 30 * MINUTE);
  }
  return found;
}

export function checkChange(engine: EngineInput, subject: BriefTask, request: CheckChange) {
  const unknown = { outlook: "unknown", fits: null };
  if (!subject.dueAt || subject.status !== "open") return unknown;
  const tomorrow = planDayStart(addDays(engine.date, 1), engine.timeZone);
  if (!engine.calendarChecked && Date.parse(subject.dueAt) > tomorrow) return unknown;
  const until = request.until ?? tomorrow;
  const last = engine.days.at(-1);
  if (!last || until <= engine.now || (until > tomorrow && (!engine.calendarChecked || until >= last.windDown))) return unknown;
  const tasks = engine.tasks.map(t => t.id === subject.id && until > tomorrow
    ? { ...t, notBefore: Math.max(t.notBefore ?? 0, until) } : t);
  const trial = tryChange({ ...engine, tasks }, { kind: "decline", taskId: subject.id, until: Math.min(until, tomorrow) });
  const row = trial.decision.outlooks.find(o => o.taskId === subject.id);
  if (!row || row.outlook === "unknown" || trial.violations.length) return unknown;
  return {
    outlook: row.outlook, fits: trial.resolves, remainingMinutes: row.remainingMinutes, shortageMinutes: trial.shortageAfter,
  };
}
