import {
  addDays, atLocal, projectSchedule, TENDENCY_MINUTES, localDate, localMinuteOfDay, planDateFor, planDayStart, type DayDecision, type EngineInput, type EngineTask,
} from "@felsmata/rhythm";
import { hasAIConsent } from "./ai-consent";
import { actionWorks } from "./action-works";
import { agreedBlocks } from "./agreed-blocks";
import type { DayPlanInput, SpreadItem } from "./day-plan";
import { futureAvailabilityFor, planningWindow, type PlanWindow } from "./future-days";
import type { PlanningTask } from "./models";
import { placeBandsFor, placeTimeline, type PlaceSpan } from "./place-preferences";
import { timeBandsFor, type Bands, type Load } from "./time-preferences";

export const MINUTE = 60_000;
const DATE_ONLY_MINUTE = 23 * 60 + 59;

export interface FutureAssignment {
  taskId: string;
  day: SpreadItem["days"][number];
  actions: { actionId: string; start: number }[];
}

function engineTasks(open: PlanningTask[], days: PlanWindow[], input: DayPlanInput) {
  const { timeZone, ratios = new Map<string, number>() } = input;
  const canPrepare = input.questions?.preparationGrant && hasAIConsent(input.profile);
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
    return [{ id: task.id, dueAt, actions, workUntil, notBefore }];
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

function remaining(tasks: EngineTask[], decision: DayDecision) {
  const booked = new Map<string, number>();
  for (const b of decision.blocks) booked.set(b.actionId, (booked.get(b.actionId) ?? 0) + (b.end - b.start) / MINUTE);
  const conflicts = new Set(decision.conflicts.map(c => c.actionId));
  return tasks.flatMap(task => {
    if (task.actions.some(a => conflicts.has(a.id))) return [];
    const actions = task.actions.flatMap(a => {
      const minutes = a.minutes - (booked.get(a.id) ?? 0);
      return minutes > 0 ? [{ ...a, minutes }] : [];
    });
    return actions.length ? [{ ...task, actions }] : [];
  });
}

export function prepareDay(input: DayPlanInput, reuse?: { today: PlanWindow; future: PlanWindow[]; spans: PlaceSpan[] }) {
  const { timeZone } = input;
  const date = planDateFor(input.now, timeZone);
  const spans = reuse?.spans ?? placeTimeline(input.events, input.places);
  const today = reuse?.today ?? planningWindow(input, date, input.events, spans);
  const future = reuse?.future ?? futureAvailabilityFor(input, date);
  const open = input.tasks.filter(task => task.status === "open" && !task.completed_at);
  const ordered = [...open].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const days = [today, ...future];
  const through = planDayStart(addDays((future.at(-1) ?? today).date, 1), timeZone);
  const dayEnd = planDayStart(addDays(today.date, 1), timeZone);
  const setAside = new Set((input.declined ?? []).filter(d => Date.parse(d.until) >= dayEnd).map(d => d.actionId));
  const paused = new Set<string>();
  const tasks = engineTasks(ordered, days, input).map(task => {
    const stopped = task.actions.every(action => setAside.has(action.id));
    if (stopped) paused.add(task.id);
    return {
      ...task, workUntil: stopped && (task.workUntil ?? Infinity) <= dayEnd ? undefined : task.workUntil,
      horizonComplete: task.dueAt === null || (task.dueAt <= through
        && (task.dueAt <= dayEnd || input.future?.calendarChecked !== false)),
    };
  });
  const agreed = (work: EngineTask[], date: string) => {
    const starts = agreedBlocks(work, ordered, date, timeZone, Date.parse(input.now));
    return date === today.date ? starts.filter(start => !setAside.has(start.actionId)) : starts;
  };
  const time = (date: string) => timeBandsFor(date, timeZone, input.timePreferences);
  const place = placeBandsFor(spans, input.placePreferences);
  const timeBands = time(today.date);
  const engine: EngineInput = {
    date: today.date, now: Date.parse(input.now), timeZone, days, tasks, horizonComplete: tasks.every(t => t.horizonComplete),
    agreed: agreed(tasks, today.date), places: spans.map(({ start, end, kind }) => ({ start, end, kind })),
    doneMinutesToday: input.doneMinutesToday ?? input.habit?.doneMinutesToday ?? 0,
    undatedToday: input.habit?.undatedToday,
    doneHeavyMinutesToday: input.doneHeavyMinutesToday ?? input.habit?.doneHeavyMinutesToday ?? 0,
    times: timesFor(input, today.date, timeBands, place, spans),
    declined: (input.declined ?? []).map(d => ({ actionId: d.actionId, until: Date.parse(d.until) })),
    ease: {
      easeToday: !input.rest && input.easeToday,
      recoveryLow: input.easeForNow === true || input.axes?.recovery === "low",
      tiredAt: input.tiredAt ? Date.parse(input.tiredAt) : undefined,
      lighterUntil: input.lighterUntil ? Date.parse(input.lighterUntil) : undefined,
    },
  };
  return { engine, open, today, future, spans, timeBands, place, tasks, agreed, time, paused };
}

export type PreparedDay = ReturnType<typeof prepareDay>;

export function projectDays(input: DayPlanInput, { engine, open, today, future, tasks, agreed, time }: PreparedDay) {
  const { decision, forecast } = projectSchedule(engine);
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
  let pending = remaining(tasks, decision);
  let tomorrow: DayDecision | undefined;
  for (const [i, day] of future.entries()) {
    if (i > 0 && pending.length === 0) break;
    const { date } = day;
    const later = forecast(i, {
      tasks: pending, agreed: agreed(pending, date), times: timesFor(input, date, time(date), placeBandsFor([])),
    });
    if (i === 0) tomorrow = later;
    count(date, later);
    pending = remaining(pending, later);
  }
  return { decision, tomorrow, spread: [...spread.values()], assignments };
}
