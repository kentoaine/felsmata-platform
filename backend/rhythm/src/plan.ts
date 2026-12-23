import { busyBetween, type Interval, type MealTimes } from "./day.js";
import { NEAR_DEADLINE_MS } from "./condition-placement.js";
import { readyTaskGraph } from "./task-dependencies.js";
import { taskKindSpec } from "./task-kind-table.js";
import { allocateDeadlines } from "./deadlines.js";
import { buildLifeDefense } from "./defense.js";
import { deferHeavyToday, increasesShortage } from "./protection.js";
import { hasPreferences, usesPlacement } from "./placement.js";
import { delayedTaskProposals } from "./planning-history.js";
import { buildSlots, freeIntervals, reconcileTaskAllocations, workingIntervals } from "./slots.js";
import { automaticAllocationInput, canonicalAdjustments, isPlanBlock, pinnedSlots, resolveAdjustedDay, type ResolvedDay } from "./adjustments.js";
import { sleepFreshness, weatherFreshness } from "./freshness.js";
import { datedWakeMinute, sleepNeed, type SleepWindow } from "./sleep.js";
import { MINUTE, addDays, atLocal, durationJa, hm, iso, localDate, localMinuteOfDay, parse, planDayStart } from "./time.js";
import type { ActionKind, Anchor, FreeSlot, NowAction, PlanningQuestion, RhythmInput, RhythmPlan, SlotChooser, TaskItem, TaskQuestion } from "./types.js";

function selectedWork(slots: FreeSlot[]) {
  return slots.flatMap(({ chosen }) => chosen?.choice === "task" && chosen.taskId
    ? [{ taskId: chosen.taskId, start: chosen.start, end: chosen.end }] : []);
}

export function dayAvailability(input: RhythmInput, dayStart: number) {
  const { date, timeZone } = input;
  const { window, meals, morningPrep, preparation, allocationEnd } = resolveAdjustedDay(input);
  const from = Math.max(dayStart, window.wakeToday, planDayStart(date, timeZone));
  const until = Math.min(allocationEnd, window.windDown - 30 * MINUTE, planDayStart(addDays(date, 1), timeZone));
  const reserved = [morningPrep, preparation].filter((w): w is Interval => !!w);
  const free = freeIntervals(input, from, until, meals, reserved, 5).map(([start, end]) => ({ start, end }));
  const freeMinutes = free.reduce((sum, w) => sum + (w.end - w.start) / MINUTE, 0);
  return { date, free, freeMinutes, dayStart, windDown: window.windDown, bedtime: window.latestBedtime, debt: window.debt };
}

/** Caller supplies the calendar and accepted adjustments belonging to this future plan day. */
export function futureWorkday(input: RhythmInput) {
  const resolved = resolveAdjustedDay(input);
  const intervals = workingIntervals(input, resolved, pinnedSlots(input)).intervals
    .map(([start, end]) => ({ start: iso(start, input.timeZone), end: iso(end, input.timeZone) }));
  return {
    intervals, reserved: selectedWork(pinnedSlots(input, resolved.conflicts)),
    bedtimeAt: iso(resolved.window.latestBedtime, input.timeZone),
  };
}

/**
 * 1日の計画を作る。確定ルールで睡眠の窓と食事と空き時間を決め、空き時間ごとの候補から chooser（AI）が1つ選ぶ。
 * chooser がない・失敗した・候補にない答えを返したときは、ルールの優先度で選ぶ。
 */
export async function buildPlan(input: RhythmInput, chooser?: SlotChooser): Promise<RhythmPlan> {
  const tz = input.timeZone;
  const resolved = resolveAdjustedDay(input);
  const { window, meals, preparation, cancelled } = resolved;
  const allPins = pinnedSlots(input);
  const pins = pinnedSlots(input, resolved.conflicts);
  const hidden = new Set([...cancelled, ...canonicalAdjustments(input)
    .filter((a) => resolved.conflicts.has(a.targetId) && !isPlanBlock(a.kind)).map((a) => a.kind)]);
  // 取り消せるのは提案。既に記録された起床の事実は古いpinで隠さない。
  if (window.wakeTodayActual || datedWakeMinute(input, input.date) !== undefined) hidden.delete("wake");
  const sleepPin = resolved.anchors.get("sleep");
  if (sleepPin && resolved.conflicts.has(sleepPin.targetId)) {
    for (const kind of ["windDown", "bath", "charge", "reattach"] as const) {
      if (!resolved.anchors.has(kind)) hidden.add(kind);
    }
  }
  const base = automaticAllocationInput(readyTaskGraph(input));
  const { intervals, shield } = workingIntervals(input, resolved, allPins);
  const timedWork = (items: FreeSlot[]) => selectedWork(items).map(r => ({ taskId: r.taskId, start: parse(r.start), end: parse(r.end) }));
  const allocateWith = (todayTasks: TaskItem[], current: Interval[], fixed: FreeSlot[], automatic?: FreeSlot[], all = input.tasks) =>
    allocateDeadlines({ ...input, tasks: all }, current, window.wakeTomorrow, timedWork(fixed), todayTasks, automatic && timedWork(automatic));
  const pinnedToday = new Set(selectedWork(pins).map(work => work.taskId));
  const conditioned = deferHeavyToday(base.tasks, shield?.condition.factor ?? 1,
    tasks => input.futureAvailability ? allocateWith(tasks, intervals, pins) : undefined,
    (task, next, previous) => task.remainingActions > 0 && !pinnedToday.has(task.id) &&
      (!previous || previous.todayWork.some(work => work.taskId === task.id)) && (!task.dueAt ||
      next?.allocations.some(row => row.taskId === task.id && row.unplacedActions === 0 && row.todayActions === 0) === true));
  const automaticInput = { ...base, tasks: conditioned.tasks };
  const forecast = conditioned.forecast;
  const reasons = forecast && new Map(forecast.allocations.map(r => [r.taskId, r.reason]));
  const todayWork = forecast?.todayWork ?? (usesPlacement(input) ? allocateWith(automaticInput.tasks, intervals, pins).todayWork : undefined);
  const now = parse(input.now);
  const futurePins = timedWork(pins).filter(pin => pin.end > now).map(pin => ({ ...pin, start: Math.max(pin.start, now) }));
  const slotsFor = (work: typeof todayWork) => buildSlots(automaticInput, intervals, window.debt, work, reasons, input.tasks, futurePins);
  let automatic = slotsFor(todayWork);
  if (hasPreferences(input) && automatic.some(slot => slot.chosen?.choice !== "task" && slot.candidates.some(c => c.choice === "task"))) {
    const earliest = allocateDeadlines(input, intervals, window.wakeTomorrow, timedWork(pins), automaticInput.tasks, undefined, false);
    const alternative = slotsFor(earliest.todayWork);
    const ruleAllocations = (slots: FreeSlot[]) => {
      const proposed = structuredClone(slots), fixed = structuredClone(pins);
      const rejected = reconcileTaskAllocations(automaticInput, proposed, input, fixed);
      return allocateWith(automaticInput.tasks, [], [...proposed, ...fixed.filter(pin => pin.targetId && !rejected.has(pin.targetId))]).allocations;
    };
    if (increasesShortage(ruleAllocations(alternative), ruleAllocations(automatic))) automatic = alternative;
  }
  if (chooser) await applyChoices(automaticInput, automatic, window.debt, chooser);
  const unavailablePins = reconcileTaskAllocations(automaticInput, automatic, input, pins);
  for (const id of unavailablePins) resolved.conflicts.add(id);
  window.planning.needsReplanning ||= unavailablePins.size > 0;
  const blockedNow = allPins.some(pin => resolved.conflicts.has(pin.targetId!)
    && parse(pin.start) <= parse(input.now) && parse(input.now) < parse(pin.end));
  const slots = [...automatic, ...pins.filter(pin => !unavailablePins.has(pin.targetId!))].sort((a, b) => parse(a.start) - parse(b.start));
  const deadlineAllocations = forecast && allocateWith(automaticInput.tasks, [], slots, automatic).allocations;
  const deferred = conditioned.deferred.filter(id => {
    const published = deadlineAllocations?.find(row => row.taskId === id);
    return !published || (published.todayActions === 0 && published.unplacedActions === 0);
  });
  const lifeDefense = shield && buildLifeDefense({
    input, shield, window, forecast, deadlineAllocations, deferred,
    whatIf: all => allocateWith(automaticInput.tasks, [], slots, automatic, all).allocations,
  });
  if (deadlineAllocations) {
    for (const row of deadlineAllocations) {
      if (deferred.includes(row.taskId))
        row.reason += "今日の負荷を抑えるため、締切前の別日に配置しました。";
    }
    const actual = new Map(deadlineAllocations.map(r => [r.taskId, r.reason]));
    for (const slot of automatic) {
      const chosen = slot.chosen;
      if (chosen?.taskId && actual.has(chosen.taskId)) chosen.reason = actual.get(chosen.taskId)!;
    }
  }

  const publishedWork = input.date === localDate(parse(input.now), tz)
    ? [...(input.previousWork ?? []), ...selectedWork(slots.filter(slot => slot.targetId))].filter(slot => {
      const start = Date.parse(slot.start);
      return Number.isFinite(start) && localDate(start, tz) === input.date;
    })
    : [];
  const delayed = delayedTaskProposals(input.tasks, input.now, publishedWork);
  return {
    date: input.date,
    timeZone: tz,
    generatedAt: iso(parse(input.now), tz),
    wakeTomorrow: iso(window.wakeTomorrow, tz),
    latestBedtime: iso(window.latestBedtime, tz),
    windDown: iso(window.windDown, tz),
    caffeineCutoff: iso(window.caffeineCutoff, tz),
    anchors: anchors(input, resolved, hidden),
    slots,
    ...(deadlineAllocations ? { deadlineAllocations } : {}),
    ...(forecast ? { plannedAllocations: forecast.allocations } : {}),
    ...(delayed.length ? { delayedTaskProposals: delayed } : {}),
    now: blockedNow ? null : nowAction(input, window, meals, slots, preparation, hidden),
    sleepDebtMinutes: window.debt,
    questions: [...followUpQuestions(input, window, meals, preparation, cancelled).filter((q) => q.topic !== "bathing" || !hidden.has("bath")),
      ...adjustmentConflictQuestion(input, resolved)],
    contextFreshness: { sleep: sleepFreshness(input), weather: weatherFreshness(input) },
    sleepPlanning: { ...window.planning, needsReplanning: window.planning.needsReplanning || meals.needsConfirmation.length > 0
      || [...cancelled].some((kind) => ["wake", "sleep", "windDown", "breakfast", "lunch", "dinner"].includes(kind)) },
    ...(lifeDefense ? { lifeDefense } : {}),
  };
}

function adjustmentConflictQuestion(input: RhythmInput, resolved: ResolvedDay): PlanningQuestion[] {
  const first = canonicalAdjustments(input).find((a) => resolved.conflicts.has(a.targetId));
  if (!first) return [];
  const labels: Record<ActionKind, string> = { wake: "起床", breakfast: "朝ごはん", lunch: "昼ごはん", dinner: "夜ごはん",
    nap: "昼寝", task: "作業", walk: "散歩", windDown: "寝る準備", sleep: "就寝", bath: "入浴", charge: "充電", reattach: "時計の再装着" };
  const title = first.kind === "task" ? input.tasks.find((task) => task.id === first.taskId)?.title ?? labels.task : labels[first.kind];
  const at = Date.parse(first.start ?? first.originalStart);
  const time = Number.isFinite(at) ? `${hm(at, input.timeZone)}の` : "";
  return [{ topic: "calendar", question: `${time}「${title}」の提案が、現在の予定・睡眠や食事の時間・残りの行動数と両立しなくなっています。この提案の時刻を変えますか？ それとも今日は外しますか？` }];
}

/** 計画の日付。深夜（朝4時まで）は前日の計画の続きとして扱う。 */
export { planDateFor } from "./time.js";

async function applyChoices(input: RhythmInput, slots: FreeSlot[], debt: number, chooser: SlotChooser): Promise<void> {
  const now = parse(input.now);
  // 終わった空き時間は聞かない。
  const open = slots.filter((s) => parse(s.end) > now && s.candidates.length > 1);
  if (open.length === 0) return;
  try {
    const decisions = await chooser.choose({
      now: input.now,
      sleepDebtMinutes: debt,
      slots: open.map((s) => ({ id: s.id, start: s.start, end: s.end,
        candidates: s.candidates.map(({ choice, title, reason }) => ({ choice, title, reason })) })),
    });
    for (const decision of decisions) {
      const slot = open.find((s) => s.id === decision.slotId);
      const picked = slot?.candidates.find((c) => c.choice === decision.choice);
      if (slot && picked) {
        slot.chosen = picked;
        slot.chosenBy = "ai";
      }
    }
  } catch {
    // AI が使えないときはルールの選択のまま。
  }
}

function anchors(input: RhythmInput, resolved: ResolvedDay, hidden: Set<ActionKind>): Anchor[] {
  const { window: w, meals, preparation, charge, reattach } = resolved;
  const tz = input.timeZone;
  const result: Anchor[] = [
    { kind: "wake", at: iso(w.wakeToday, tz), title: "起床", evidence: ["phillips2017"] },
    { kind: "breakfast", at: iso(meals.breakfast, tz), title: meals.needsConfirmation.includes("breakfast") ? "朝ごはんの時間を相談" : meals.breakfastQuick ? "朝ごはん（さっと）" : "朝ごはん", evidence: ["wehrens2017"] },
    { kind: "lunch", at: iso(meals.lunch, tz), title: meals.needsConfirmation.includes("lunch") ? "昼ごはんの時間を相談" : "昼ごはん", evidence: ["wehrens2017"] },
    { kind: "dinner", at: iso(meals.dinner, tz), title: meals.needsConfirmation.includes("dinner") ? "夜ごはんの時間を相談" : "夜ごはんの候補", evidence: ["gu2020", "duan2021"] },
    { kind: "windDown", at: iso(w.windDown, tz), title: "寝る準備", evidence: ["chang2015"] },
    { kind: "sleep", at: iso(w.latestBedtime, tz), title: w.planning.needsReplanning ? "就寝時刻を相談" : w.planning.goalConfirmed ? "就寝" : "就寝の仮案", evidence: ["watson2015"] },
  ];
  if (preparation) {
    result.push(
      { kind: "bath", at: iso(preparation[0], tz), title: "入浴の候補", evidence: ["haghayegh2019"] },
    );
  }
  if (charge !== null) result.push({ kind: "charge", at: iso(charge, tz), title: "必要なら端末を充電", evidence: [] });
  if (reattach !== null) result.push({ kind: "reattach", at: iso(reattach, tz), title: "時計を使う場合は再装着", evidence: [] });
  return result.filter((anchor) => !hidden.has(anchor.kind)).map((anchor) => {
    const adjustment = resolved.anchors.get(anchor.kind);
    if (anchor.kind === "wake" && (w.wakeTodayActual || datedWakeMinute(input, input.date) !== undefined) && adjustment
      && (adjustment.action !== "move" || Date.parse(adjustment.start ?? "") !== w.wakeToday)) return anchor;
    return adjustment ? { ...anchor, targetId: adjustment.targetId } : anchor;
  }).sort((a, b) => parse(a.at) - parse(b.at));
}

const BEDTIME_ADVANCE_TO_CONFIRM_MINUTES = 60;

function earlierThanReportedBedtime(input: RhythmInput, window: SleepWindow): boolean {
  if (window.wakeTodayActual || !input.reportedBedtime) return false;
  const at = Date.parse(input.reportedBedtime);
  if (!Number.isFinite(at) || at > parse(input.now)) return false;
  const date = localDate(at, input.timeZone);
  if (date !== input.date && date !== addDays(input.date, -1)) return false;
  const nextNight = atLocal(addDays(date, 1), localMinuteOfDay(at, input.timeZone), input.timeZone);
  return nextNight - window.latestBedtime >= BEDTIME_ADVANCE_TO_CONFIRM_MINUTES * MINUTE;
}

type Level = 1 | 2 | 3;
const taskChecks: Record<TaskQuestion["gap"], { uncertainty: Level; burden: Level; question: string }> = {
  count: { uncertainty: 3, burden: 1, question: "まず次の1個からにしよか。今日はこの数でいけそう？" },
  quantity: { uncertainty: 2, burden: 3, question: "このくらいの量で合ってる？" },
  deadline: { uncertainty: 1, burden: 1, question: "今日の順番を決めよか。今日中の締切はある？" },
  breakdown: { uncertainty: 3, burden: 2, question: "最初の行動をもう一段分けよか。どこまでできたら一区切りにする？" },
};

export function taskQuestionScore(candidate: TaskQuestion, now: number, placed: boolean): number {
  const until = candidate.dueAt ? Date.parse(candidate.dueAt) - now : Infinity;
  const urgent = until >= 0 && until <= NEAR_DEADLINE_MS;
  if (!placed && candidate.dueAt && !urgent) return 0;
  const impact: Level = urgent ? 3 : placed ? 2 : 1;
  const relevance: Level = placed || (urgent && until <= 24 * 60 * MINUTE) ? 3 : urgent ? 2 : 1;
  const { uncertainty, burden } = taskChecks[candidate.gap];
  return impact * uncertainty * relevance / burden;
}

export function chooseTaskQuestion(questions: readonly TaskQuestion[], now: number, placed: ReadonlySet<string>): TaskQuestion | undefined {
  return questions.map(q => ({
    q, score: taskQuestionScore(q, now, placed.has(q.taskId)), due: q.dueAt ? Date.parse(q.dueAt) : Infinity,
  })).filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || a.due - b.due || a.q.taskId.localeCompare(b.q.taskId, "en")
      || a.q.gap.localeCompare(b.q.gap, "en"))[0]?.q;
}

export function taskQuestionsFor(input: Pick<RhythmInput, "now" | "tasks">): TaskQuestion[] {
  const questions: TaskQuestion[] = [];
  const now = parse(input.now);
  for (const { id, dueAt, planningGaps, remainingActions } of input.tasks) {
    if (!planningGaps || remainingActions <= 0) continue;
    const add = (gap: TaskQuestion["gap"], proposal = "") => {
      questions.push({ topic: "task", taskId: id, dueAt, gap, question: proposal + taskChecks[gap].question });
    };
    if (!dueAt) add("deadline");
    else if (Date.parse(dueAt) >= now && Date.parse(dueAt) <= now + NEAR_DEADLINE_MS) {
      if (planningGaps.missingQuantityFor) {
        const spec = taskKindSpec(planningGaps.missingQuantityFor);
        const amount = spec.kind === "exam" ? `講義${String(spec.defaultQuantity)}回分`
          : `${String(spec.defaultQuantity)}${spec.kind === "coordination" ? "人" : spec.unit}`;
        add("quantity", `ひとまず全体で${amount}と見てるで。`);
      } else if (planningGaps.confirmCount) add("count");
    }
    if (planningGaps.breakdown) add("breakdown");
  }
  return questions;
}

function followUpQuestions(input: RhythmInput, window: SleepWindow, meals: MealTimes, preparation: Interval | null, cancelled: Set<ActionKind>): PlanningQuestion[] {
  const questions: PlanningQuestion[] = taskQuestionsFor(input);
  for (const conflict of window.wakeConflicts) {
    const clock = `${Math.floor(conflict.wakeMinute / 60)}:${String(conflict.wakeMinute % 60).padStart(2, "0")}`;
    questions.push({ topic: "sleep", question: conflict.nonexistentTime
      ? `${conflict.date}の${clock}は、この地域の時刻の切り替わりで存在しません。起床時刻を何時にしますか？`
      : `${conflict.date}の起床は指定された${clock}のままにしていますが、固定予定までの準備時間を確保できません。起床時刻か予定を調整できますか？` });
  }
  if (!window.planning.goalConfirmed) questions.push({ topic: "sleep", question: `睡眠目標はまだ仮置きです。まず${durationJa(window.planning.goalMinutes)}を目標にしてみますか？` });
  const sleepOverlapsEvent = input.events.some((event) => event.category !== "free" && (!event.allDay || event.fixed)
    && parse(event.start) < window.wakeTomorrow && parse(event.end) > window.latestBedtime);
  if (sleepOverlapsEvent) questions.push({ topic: "sleep", question: `${hm(window.latestBedtime, input.timeZone)}からの睡眠と予定が重なっています。予定の時刻を調整できそうですか？` });
  else if (window.planning.preferredBedtimeConflict || (window.planning.bedtimeAdvanceMinutes ?? 0) >= BEDTIME_ADVANCE_TO_CONFIRM_MINUTES ||
    (!cancelled.has("sleep") && earlierThanReportedBedtime(input, window))) {
    questions.push({ topic: "sleep", question: `明朝${hm(window.wakeTomorrow, input.timeZone)}に起きて睡眠を確保するなら、${hm(window.latestBedtime, input.timeZone)}ごろに就寝できそうですか？` });
  }
  if (sleepFreshness(input) !== "fresh") questions.push({ topic: "sleep", question: "昨夜の睡眠はまだ確認できていません。今朝は何時に起きましたか？" });
  if (weatherFreshness(input) !== "fresh") questions.push({ topic: "weather", question: "今の場所の天気は未確認です。外に出られそうですか？" });
  const longBusy = busyBetween(input.events, parse(input.now), parse(input.now) + 24 * 60 * MINUTE)
    .some(([start, end]) => end - start >= 8 * 60 * MINUTE);
  if (longBusy || input.events.some((event) => event.allDay && event.fixed && event.category === "unknown")) {
    questions.push({ topic: "calendar", question: "長い予定の合間に少し話すなら、何時がよさそうですか？" });
  }
  if (meals.needsConfirmation.length) questions.push({ topic: "meals", mealSlots: meals.needsConfirmation,
    question: "食事を取れる空き時間がまだ確認できません。予定の間に30分ほど食事の時間を取れそうですか？" });
  if (!cancelled.has("bath")) questions.push({ topic: "bathing", question: preparation
    ? `${hm(preparation[0], input.timeZone)}ごろに入浴できそうですか？`
    : "就寝前の入浴候補が予定と重なっています。今日は短いシャワーに変更できそうですか？" });
  if (["wake", "sleep", "windDown"].some((kind) => cancelled.has(kind as ActionKind))) {
    questions.push({ topic: "sleep", question: "睡眠に関する提案を取り消しました。睡眠時間は確保したまま、都合のよい時刻を確認できますか？" });
  }
  if (["breakfast", "lunch", "dinner"].some((kind) => cancelled.has(kind as ActionKind))) {
    questions.push({ topic: "meals", question: "食事の提案を取り消しました。食べたことにはせず、食事の時間を確保したままにしています。何時なら取れそうですか？" });
  }
  return questions;
}

function nowAction(input: RhythmInput, w: SleepWindow, meals: MealTimes, slots: FreeSlot[], preparation: Interval | null, cancelled: Set<ActionKind>): NowAction | null {
  const tz = input.timeZone;
  const now = parse(input.now);
  const need = sleepNeed(input.profile);

  // 起床の目安より早くても、朝5時を過ぎていれば起きているものとして扱う。
  const night = now >= w.latestBedtime || (now < w.wakeToday && localMinuteOfDay(now, tz) < 5 * 60);
  if (night && cancelled.has("sleep")) return null;
  if (night && w.planning.conflictingEventIds.length) {
    return { kind: "windDown", title: "就寝と予定の調整を相談", reason: "予定と重なっています。睡眠時間を自動で短くせず、明朝までの段取りを確認します", evidence: ["watson2015"] };
  }
  if (night) {
    if (cancelled.has("sleep")) return null;
    return { kind: "sleep", title: "そろそろ寝よう", reason: `明日は${hm(w.wakeTomorrow, tz)}に起きるから`,
      start: iso(w.latestBedtime, tz), evidence: ["watson2015"] };
  }
  if (now >= w.windDown) {
    if (cancelled.has("windDown")) return null;
    return { kind: "windDown", title: "寝る準備を始めよう",
      reason: `${hm(w.latestBedtime, tz)}ごろから${durationJa(need)}の睡眠時間を確保するための${w.planning.goalConfirmed ? "候補です" : "仮案です"}`,
      start: iso(w.windDown, tz), end: iso(w.latestBedtime, tz), evidence: ["watson2015", "chang2015"] };
  }

  if (preparation && !cancelled.has("bath") && now >= preparation[0] && now < preparation[1]) {
    return { kind: "bath", title: "入浴できそう？", reason: "就寝前の候補です。都合に合わせて時刻を変えられます",
      start: iso(preparation[0], tz), end: iso(preparation[1], tz), evidence: ["haghayegh2019"] };
  }

  const current = slots.find((s) => s.chosen && parse(s.chosen.start) <= now && now < parse(s.chosen.end));
  if (current?.chosen) return fromCandidate(current.chosen);

  const meal = ([["breakfast", meals.breakfast], ["lunch", meals.lunch], ["dinner", meals.dinner]] as const)
    .find(([kind, at]) => !cancelled.has(kind) && Math.abs(now - at) <= 30 * MINUTE && !input.meals[kind]?.eaten);
  if (meal) {
    const [kind, at] = meal;
    if (meals.needsConfirmation.includes(kind)) {
      return { kind, title: "食事の時間を相談しよう", reason: "予定と重なるため、食べられる時刻を確認したいから", evidence: [] };
    }
    const title = kind === "breakfast" ? (meals.breakfastQuick ? "朝ごはんをさっと" : "朝ごはんを食べよう")
      : kind === "lunch" ? "昼ごはんを食べよう" : "夜ごはんを食べよう";
    return { kind, title, reason: "毎日だいたい同じ時刻に食べるため", start: iso(at, tz), evidence: ["wehrens2017"] };
  }

  const next = slots.map((s) => s.chosen).filter((c) => c && parse(c.start) > now)[0];
  if (next) return fromCandidate(next);

  if (cancelled.has("windDown")) return null;
  return { kind: "windDown", title: `${hm(w.windDown, tz)}から寝る準備`,
    reason: `${hm(w.latestBedtime, tz)}ごろから${durationJa(need)}の睡眠時間を確保するための${w.planning.goalConfirmed ? "候補です" : "仮案です"}`,
    start: iso(w.windDown, tz), end: iso(w.latestBedtime, tz), evidence: ["watson2015"] };
}

function fromCandidate(c: NonNullable<FreeSlot["chosen"]>): NowAction {
  return { kind: c.choice, title: c.title, reason: c.reason, start: c.start, end: c.end, evidence: c.evidence,
    ...(c.choice === "task" && c.taskId ? { taskId: c.taskId } : {}) };
}
