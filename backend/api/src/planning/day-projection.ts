import {
  addDays, atLocal, comparePlanIds, dayPauses, projectSchedule, projectWork, TENDENCY_MINUTES, localDate, localMinuteOfDay, planDateFor, planDayStart,
  type DayDecision, type EngineInput, type EngineTask,
} from "@felsmata/rhythm";
import { hasAIConsent } from "../ai/ai-consent";
import { actionWorks } from "../tasks/action-works";
import { agreedBlocks } from "./agreed-blocks";
import type { DayPlanInput, SpreadItem } from "./day-plan";
import { futureAvailabilityFor, planningWindow, type PlanWindow } from "./future-days";
import type { PlanningTask } from "../models";
import { placeBandsFor, placeTimeline, type PlaceSpan } from "./place-preferences";
import { timeBandsFor, type Bands, type Load } from "./time-preferences";

export const MINUTE = 60_000;
const DATE_ONLY_MINUTE = 23 * 60 + 59;

export interface FutureAssignment {
  taskId: string;
  day: SpreadItem["days"][number];
  actions: { actionId: string; start: number }[];
}

function engineTasks(open: PlanningTask[], days: PlanWindow[], input: DayPlanInput, canPrepare: boolean) {
  const { timeZone, ratios = new Map<string, number>() } = input;
  const bedtimes = new Map(days.map(d => [d.date, d.bedtime]));
  return open.flatMap((task): EngineTask[] => {
    const actions = actionWorks(task, ratios, canPrepare);
    if (!actions.length) return [];
    const dueAt = task.due_at ? Date.parse(task.due_at) : null;
    const notBefore = task.planned_at && Date.parse(task.planned_at) > Date.parse(input.now)
      ? Date.parse(task.planned_at) : undefined;
    const eve = dueAt !== null && localMinuteOfDay(dueAt, timeZone) === DATE_ONLY_MINUTE
      ? addDays(localDate(dueAt, timeZone), -1) : undefined;
    const workUntil = eve ? bedtimes.get(eve) : undefined;
    const started = (task.fm_task_nodes?.some(n => n.is_action && !!n.done_at) ?? task.fm_task_steps.some(s => s.done_at))
      || actions.some(action => input.habit?.startedActions?.has(action.id));
    return [{ id: task.id, dueAt, actions, workUntil, notBefore, started, teamLinked: input.teamTaskIds?.has(task.id) }];
  });
}

function timesFor(input: DayPlanInput, date: string, time: Bands, place: Bands, spans: PlaceSpan[] = []): EngineInput["times"] {
  const { habit, timeZone } = input;
  const byPlace = new Map(habit?.places.map(p => [p.place, p.weight]));
  const locations = spans.flatMap(({ start, end, kind }) => {
    const weight = byPlace.get(kind);
    return weight ? [{ start, end, weight, source: "place" as const }] : [];
  });
  const windows = (load: Load) => ({
    tendencies: [...locations, ...(habit?.times ?? []).filter(t => t.load === load).map(({ startMinute, weight }) => ({
      start: atLocal(date, startMinute, timeZone), end: atLocal(date, startMinute + TENDENCY_MINUTES, timeZone),
      source: "time" as const, weight,
    }))],
    avoid: [...time[load].avoid, ...place[load].avoid],
    suits: [...time[load].suits, ...place[load].suits.map(span => ({ ...span, source: "place" as const }))],
  });
  return { 1: windows("light"), 2: windows("normal"), 3: windows("heavy") };
}

export function prepareDay(input: DayPlanInput, reuse?: { today: PlanWindow; future: PlanWindow[]; spans: PlaceSpan[] }) {
  const { timeZone } = input;
  const date = planDateFor(input.now, timeZone);
  const spans = reuse?.spans ?? placeTimeline(input.events, input.places);
  const today = reuse?.today ?? planningWindow(input, date, input.events, spans);
  const future = reuse?.future ?? futureAvailabilityFor(input, date, today.capacity);
  const open = input.tasks.filter(task => task.status === "open" && !task.completed_at);
  const ordered = [...open].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || comparePlanIds(a.id, b.id));
  const days = [today, ...future];
  const through = planDayStart(addDays((future.at(-1) ?? today).date, 1), timeZone);
  const dayEnd = planDayStart(addDays(today.date, 1), timeZone);
  const declined = (input.declined ?? []).map(d => ({ actionId: d.actionId, until: Date.parse(d.until) }));
  const preparationAllowed = input.questions?.preparationGrant === true && hasAIConsent(input.profile);
  const pauses = dayPauses(engineTasks(ordered, days, input, preparationAllowed), declined, dayEnd, timeZone);
  const tasks = pauses.tasks.map(task => ({
    ...task, horizonComplete: task.dueAt === null || (task.dueAt <= through
      && (task.dueAt <= dayEnd || input.future?.calendarChecked !== false)),
  }));
  const agreed = (date: string) => {
    const starts = agreedBlocks(tasks, ordered, date, timeZone, Date.parse(input.now));
    return date === today.date ? starts.filter(start => !pauses.setAside.has(start.actionId)) : starts;
  };
  const pending = input.previousStarts?.size ? new Map(tasks.flatMap(t => t.actions.map(a => [a.id, a] as const))) : undefined;
  const previous = (date: string, fixed: EngineInput["agreed"]) => {
    const saved = input.previousStarts?.get(date);
    if (!saved || !pending || (date !== today.date && input.future?.calendarChecked === false)) return;
    const starts = saved.filter(({ actionId, partIndex }) => {
      const action = pending.get(actionId);
      if (!action || (partIndex === 1 && fixed.some(b => b.actionId === actionId))) return false;
      return date !== today.date || (!action.continued && !input.habit?.historyUnavailable && !input.habit?.startedActions?.has(actionId));
    });
    return starts.length ? starts : undefined;
  };
  const time = (date: string) => timeBandsFor(date, timeZone, input.timePreferences);
  const place = placeBandsFor(spans, input.placePreferences);
  const timeBands = time(today.date);
  const doneHeavy = input.doneHeavyMinutesToday ?? input.habit?.doneHeavyMinutesToday ?? 0;
  const fixed = agreed(today.date);
  const engine: EngineInput = {
    date: today.date, now: Date.parse(input.now), timeZone, tasks, horizonComplete: tasks.every(t => t.horizonComplete),
    preparationAllowed, calendarChecked: input.future?.calendarChecked,
    days: [{ ...today, previous: previous(today.date, fixed) }, ...future.map(day => {
      const starts = agreed(day.date);
      return { ...day, agreed: starts, previous: previous(day.date, starts),
        times: timesFor(input, day.date, time(day.date), placeBandsFor([])) };
    })],
    agreed: fixed, places: spans.map(({ start, end, kind }) => ({ start, end, kind })),
    doneMinutesToday: input.doneMinutesToday ?? input.habit?.doneMinutesToday ?? 0,
    undatedToday: input.habit?.undatedToday,
    doneHeavyMinutesToday: typeof doneHeavy === "number" ? { cognitive: doneHeavy, physical: doneHeavy } : doneHeavy,
    times: timesFor(input, today.date, timeBands, place, spans),
    declined,
    ease: {
      tiredAt: input.tiredAt ? Date.parse(input.tiredAt) : undefined,
      lighterUntil: input.lighterUntil ? Date.parse(input.lighterUntil) : undefined,
    },
  };
  return { engine, open, today, future, spans, timeBands, place, tasks, paused: pauses.paused, revision: !!reuse };
}

export type PreparedDay = ReturnType<typeof prepareDay> & { tested?: ReturnType<typeof projectSchedule>["tested"] };

export function projectDays(input: DayPlanInput, { engine, open, today, future, tasks, revision }: PreparedDay) {
  const schedule = revision ? projectWork(engine) : projectSchedule(engine);
  const tested = "tested" in schedule ? schedule.tested : undefined;
  const { decision } = schedule;
  const suggestions = input.habit?.breakdownSuggestions.filter(({ taskId, actionId }) =>
    tasks.some(t => t.id === taskId && t.actions.some(a => a.id === actionId)));
  if (suggestions?.length) decision.breakdownSuggestions = suggestions;
  const spread = new Map<string, SpreadItem>();
  const dueDates = new Map(open.map(task => [task.id, task.due_at]));
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const { taskId, remainingMinutes } of decision.outlooks) {
    const task = byId.get(taskId), dueAt = dueDates.get(taskId);
    if (!task || !dueAt) continue;
    spread.set(taskId, {
      taskId, dueAt, remainingActions: task.actions.length, remainingMinutes, todayActions: 0,
      days: [], unplacedActions: task.actions.length, unplacedMinutes: remainingMinutes, horizonComplete: task.horizonComplete,
    });
  }
  const assignments: FutureAssignment[] = [];
  const counted = new Set<string>();
  function count(date: string, day: DayDecision) {
    const actions = new Map<string, FutureAssignment["actions"]>();
    const portions = new Map<string, { actionId: string; minutes: number; continued: boolean }>();
    for (const b of day.blocks) {
      const item = spread.get(b.taskId);
      if (!item) continue;
      const prior = item.days.at(-1);
      const row: SpreadItem["days"][number] = prior?.date === date ? prior : { date, actionCount: 0, minutes: 0 };
      if (row !== prior) {
        item.days.push(row);
        if (date !== today.date) {
          const starts: FutureAssignment["actions"] = [];
          assignments.push({ taskId: b.taskId, day: row, actions: starts });
          actions.set(b.taskId, starts);
        }
      }
      if (b.part.index === 1) actions.get(b.taskId)?.push({ actionId: b.actionId, start: b.start });
      const minutes = (b.end - b.start) / MINUTE;
      const portion = portions.get(b.actionId);
      if (portion) {
        portion.minutes += minutes;
      } else {
        const step = { actionId: b.actionId, minutes, continued: counted.has(b.actionId) };
        (row.steps ??= []).push(step);
        portions.set(b.actionId, step);
      }
      row.minutes += minutes;
      item.unplacedMinutes -= minutes;
      if (!counted.has(b.actionId)) {
        counted.add(b.actionId);
        row.actionCount++;
        item.unplacedActions--;
        if (date === today.date) item.todayActions++;
      }
    }
  }
  count(today.date, decision);
  const futureDecisions = schedule.futureDecisions.slice(0, future.length);
  for (const [i, later] of futureDecisions.entries()) {
    const day = future[i];
    if (day) count(day.date, later);
  }
  return { decision, futureDecisions, tomorrow: futureDecisions[0], spread: [...spread.values()], assignments, tested };
}
