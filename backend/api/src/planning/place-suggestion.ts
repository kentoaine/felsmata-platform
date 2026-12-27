import { firstPieceMinutes, needOf, atLocal, isNearDeadline, localIso, localMinuteOfDay, PLAN_DAY_START_MINUTE, type PlaceTendency } from "@felsmata/rhythm";
import { actionWorks, loadFor } from "../tasks/action-works";
import type { PlaceKind } from "../memory/memory-context";
import type { PlanningTask, ProfileRow } from "../models";
import { placeBandsFor, type PlacePreference, type PlaceTag } from "./place-preferences";
import { knownActionCount, taskActions } from "../tasks/task-actions";

const MINUTE = 60_000;
/** 1計画日に出す提案の上限。朝・昼・夕方の移動ごとに1回ずつを想定する。 */
export const DAILY_LIMIT = 3;
/** 断られた後に黙る時間。同じ移動の続き（次の到着や予定の終わり）で重ねて出さない。 */
const DECLINED_QUIET_MS = 120 * MINUTE;
/** 同じ場所で同じきっかけが続いたとき（境界の出入りの揺れ）に重ねない時間。 */
const REPEAT_MS = 30 * MINUTE;
/** 記録が閉じていなくても、予定の分数とこの時間を過ぎたら集中中とはみなさない。 */
const FOCUS_GRACE_MS = 5 * MINUTE;
/** 就寝のこの時間前からは提案しない。 */
const BEFORE_BED_MS = 60 * MINUTE;
/** 合意した開始時刻の1時間前から10分後までなら、その行動を最優先にする。 */
const AGREED_BEFORE_MS = 60 * MINUTE;
const AGREED_AFTER_MS = 10 * MINUTE;

export type Trigger = "arrived" | "left" | "event_ended";
export type SuggestionReason = "agreed_start" | "deadline" | "place_suits_memory" | "place_suits_record" | "open_task";
export type SkipReason = "quiet_hours" | "focusing" | "daily_limit" | "declined_recently" | "repeat" | "too_short" | "nothing_fits";

export interface PastPrompt {
  createdAt: number;
  planDate: string;
  trigger: Trigger;
  place: PlaceTag;
  taskId: string;
  nodeId: string | null;
  response: "accepted" | "declined" | null;
}

export interface OpenFocus { startedAt: number; plannedMinutes: number }

export interface SuggestionInput {
  now: number;
  planDate: string;
  timeZone: string;
  trigger: Trigger;
  place: PlaceTag;
  nextEventAt?: number;
  profile: Pick<ProfileRow, "wake_minutes" | "bedtime_minutes">;
  tasks: readonly PlanningTask[];
  ratios?: ReadonlyMap<string, number>;
  placePreferences: readonly PlacePreference[];
  tendencies: readonly PlaceTendency[];
  history: readonly PastPrompt[];
  openFocus: readonly OpenFocus[];
}

export interface Suggestion {
  taskId: string;
  nodeId: string | null;
  taskTitle: string;
  minutes: number;
  title: string;
  reason: SuggestionReason;
  notice: { title: string; body: string };
}

export type SuggestionResult = { suggestion: Suggestion } | { skip: SkipReason };

const PLACE_TITLES: Record<PlaceKind, string> = { home: "自宅", work: "学校・職場", away: "出先", other: "いまの場所" };

function quietHours({ now, timeZone, profile }: SuggestionInput) {
  const minute = localMinuteOfDay(now, timeZone);
  const planMinute = minute < PLAN_DAY_START_MINUTE ? minute + 1440 : minute;
  return planMinute < profile.wake_minutes || planMinute >= profile.bedtime_minutes - BEFORE_BED_MS / MINUTE;
}

function skipFor(input: SuggestionInput): SkipReason | undefined {
  const { now, history } = input;
  if (quietHours(input)) return "quiet_hours";
  if (input.openFocus.some(({ startedAt, plannedMinutes }) =>
    startedAt <= now && now - startedAt < plannedMinutes * MINUTE + FOCUS_GRACE_MS)) return "focusing";
  if (history.filter(p => p.planDate === input.planDate).length >= DAILY_LIMIT) return "daily_limit";
  if (history.some(p => p.response === "declined" && now - p.createdAt < DECLINED_QUIET_MS)) return "declined_recently";
  if (history.some(p => p.trigger === input.trigger && p.place.kind === input.place.kind && now - p.createdAt < REPEAT_MS)) return "repeat";
  return undefined;
}

interface Candidate {
  task: PlanningTask;
  action: ReturnType<typeof taskActions>[number];
  remaining: number;
  minutes: number;
  reason: SuggestionReason;
  tier: number;
  dueAt: number | null;
}

/** 合意した開始、締切の近さ、場所の記憶、場所の実績の順に選ぶ。向かない場所では合意か締切がない限り出さない。 */
function candidates(input: SuggestionInput): Candidate[] {
  const { now } = input;
  const until = atLocal(input.planDate, input.profile.bedtime_minutes, input.timeZone) - BEFORE_BED_MS;
  const span = [{ start: now, end: until, ...input.place }];
  const memory = placeBandsFor(span, input.placePreferences);
  const record = input.tendencies.find(t => t.place === input.place.kind);
  const ratios = input.ratios ?? new Map<string, number>();
  const declinedToday = new Set(input.history.filter(p => p.planDate === input.planDate && p.response === "declined")
    .map(p => p.nodeId ?? p.taskId));
  return input.tasks.flatMap((task): Candidate[] => {
    if (task.status !== "open" || task.completed_at) return [];
    const actions = taskActions(task);
    const action = actions[0];
    if (!action || declinedToday.has(action.provisional ? task.id : action.id)) return [];
    const plannedAt = task.planned_at ? Date.parse(task.planned_at) : NaN;
    if (Number.isFinite(plannedAt) && plannedAt > now + AGREED_AFTER_MS) return [];
    const dueAt = task.due_at ? Date.parse(task.due_at) : null;
    const work = actionWorks(task, ratios)[0];
    if (!work || (work.place && work.place !== input.place.kind)) return [];
    const load = loadFor[needOf(work)];
    const minutes = firstPieceMinutes(work);
    const start = Number.isFinite(plannedAt) ? Math.max(now, plannedAt) : now;
    if (start + minutes * MINUTE > Math.min(until, dueAt ?? Infinity)) return [];
    const agreed = Number.isFinite(plannedAt) && plannedAt >= now - AGREED_BEFORE_MS;
    const urgent = isNearDeadline(dueAt, now) || (dueAt !== null && dueAt < now);
    const avoided = memory[load].avoid.length > 0;
    const reason: SuggestionReason = agreed ? "agreed_start" : urgent ? "deadline"
      : memory[load].suits.length ? "place_suits_memory" : record && record.weight > 0 ? "place_suits_record" : "open_task";
    if (avoided && !agreed && !urgent) return [];
    const tier = ["agreed_start", "deadline", "place_suits_memory", "place_suits_record", "open_task"].indexOf(reason);
    return [{ task, action, minutes, remaining: knownActionCount(task, actions) ? actions.length : 0, reason, tier, dueAt }];
  }).sort((a, b) => a.tier - b.tier || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.task.id.localeCompare(b.task.id, "en"));
}

function hoursBetween(from: number, to: number) {
  return Math.max(1, Math.floor((to - from) / (60 * MINUTE)));
}

function clock(epoch: number, timeZone: string) {
  return localIso(epoch, timeZone).slice(11, 16);
}

/** 通知は「数字つきの事実。行動を1つ。」の型だけにし、体調や健康には触れない。 */
function noticeFor(input: SuggestionInput, choice: Candidate): Suggestion["notice"] {
  const { now, timeZone } = input;
  const plannedAt = choice.task.planned_at ? Date.parse(choice.task.planned_at) : NaN;
  const record = input.tendencies.find(t => t.place === input.place.kind);
  const fact = choice.reason === "agreed_start" ? `${clock(plannedAt, timeZone)}に始めると決めていた`
    : choice.reason === "deadline" && choice.dueAt !== null
      ? choice.dueAt < now ? `締切から${String(hoursBetween(choice.dueAt, now))}時間たっている`
        : `締切まであと${String(hoursBetween(now, choice.dueAt))}時間`
      : choice.reason === "place_suits_record" && record ? `ここでは直近${String(record.total)}回中${String(record.done)}回やれた`
        : input.nextEventAt !== undefined ? `次の予定まで${String(Math.floor((input.nextEventAt - now) / MINUTE))}分`
          : choice.remaining ? `残り${String(choice.remaining)}個` : `いま${clock(now, timeZone)}`;
  return {
    title: input.place.name ?? PLACE_TITLES[input.place.kind],
    body: `${fact}。${choice.task.title}「${choice.action.title}」を1つ。`,
  };
}

export function suggestHere(input: SuggestionInput): SuggestionResult {
  const skip = skipFor(input);
  if (skip) return { skip };
  const choices = candidates(input);
  if (!choices.length) return { skip: "nothing_fits" };
  const until = (input.nextEventAt ?? Infinity) - 5 * MINUTE;
  const choice = choices.find(({ task, minutes }) => {
    const start = task.planned_at ? Math.max(input.now, Date.parse(task.planned_at)) : input.now;
    return start + minutes * MINUTE <= until;
  });
  if (!choice) return { skip: "too_short" };
  return {
    suggestion: {
      taskId: choice.task.id,
      nodeId: choice.action.provisional ? null : choice.action.id,
      taskTitle: choice.task.title, minutes: choice.minutes,
      title: choice.action.title,
      reason: choice.reason,
      notice: noticeFor(input, choice),
    },
  };
}
