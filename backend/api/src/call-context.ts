import { addDays, chooseTaskQuestion, conditionDrivers, localDate, planDayStart, type AxisKind, type Block, type ConditionAxes } from "@felsmata/rhythm";
import { hasAIConsent } from "./ai-consent";
import type { PreviousStart } from "./call-agreements";
import { deadlineRisks } from "./deadline-risk";
import { selectCallMemories } from "./call-memories";
import { chooseCallReason, describeReason, nextDayLabel, safeTaskTitle } from "./call-reason";
import type { CurrentWeight } from "./call-weight";
import type { CallPlanContext, DayPlan, PlacedBlock } from "./day-plan";
import type { PlaceTag } from "./place-preferences";
import { eveningGoal, type eveningCandidates, type PriorityTask } from "./evening";
import type { CallStyle } from "./call-style";
import type { CallKind, MemoryRow, ProfileRow, PlanningTask } from "./models";
import { missedLabel, type MissedCall } from "./ring-history";
import { knownActionCount, taskActions } from "./task-actions";
import { taskKindsForCall, taskWeightsText } from "./task-kind-text";

export { titleKey } from "./task-actions";

export interface CallContextInput extends Partial<CallPlanContext> {
  kind: CallKind;
  style?: CallStyle;
  missedCall?: MissedCall;
  now: string;
  timeZone: string;
  profile: ProfileRow;
  plan: DayPlan;
  agreements?: PreviousStart[] | null;
  eveningTasks?: ReturnType<typeof eveningCandidates>;
  tasks: PlanningTask[];
  categories: string[];
  recentSummaries: string[];
  memories: MemoryRow[];
  relatedMemories?: MemoryRow[];
  localMemories: string[];
  /** 本人が通話で決めた、類型ごとの進め方。 */
  taskWeights: CurrentWeight[];
  /** 分解のときに作った、まだ答えも通話での確認もしていない選択式の質問。 */
  decisionQuestions?: DecisionQuestion[];
}

export interface DecisionQuestion {
  id: string;
  taskId: string;
  question: string;
  options: string[];
}

/** ElevenLabs のエージェントに通話ごとに渡す値。プロンプトの {{名前}} と対応する。 */
export interface CallVariables {
  call_kind: string;
  call_goal: string;
  opening_line: string;
  user_name: string;
  now_local: string;
  /** 「明日」「金曜」を日付に直すための今日の日付（例 2026-12-12（土））。 */
  today_local: string;
  condition_note: string;
  schedule: string;
  proposed_plan: string;
  open_tasks: string;
  deadline_risk: string;
  categories: string;
  bedtime: string;
  memory: string;
  task_kinds: string;
  task_weights: string;
}

const MAX_DEADLINE_NOTES = 3;

export const MANUAL_OPENINGS = [
  "{name}どないしたん？",
  "おっ、{name}なんかあったん？",
  "おっ、{name}なんか思いついたん？",
  "{name}なんか聞いてほしいことあるん？",
  "もしもし、{name}どしたん？",
  "はいはーい、{name}どないしたん？",
] as const;

const GOALS: Record<CallKind, string> = {
  morning: "今日の予定とタスクを短く確認し、今日は何個、どの行動を、何時から始めるかを1つずつ本人と合意する。",
  evening: "今日できたことを確かめ、続きがあれば翌日の開始時刻と個数を相談し、就寝の時刻を確認して早めに切り上げる。",
  checkin: "いまの空き時間に何を1つやるかを決めて、すぐ始められる状態にする。",
  nudge: "合意した時刻を過ぎてもまだ始めていないタスクを、いまの場所と時間帯に向くなら次の行動を1個だけ提案する。いま無理なら次に取り組む時刻を相談する。",
  manual: "本人の用件を聞き、計画を相談するなら、今日は何個、どの行動を、何時から始めるかを一緒に決める。",
};

const LEVEL_NOTE = { low: "今日の余裕の目安は低め。", steady: "今日の余裕の目安はいつもどおり。", good: "今日の余裕の目安は高め。" } as const;
const EASED_NOTE = "今日の集中の上限を抑えてある。理由は説明しない。";
const CAUTION_NOTE = "余裕の目安や理由も話さず、体調やその原因は断定しない。";

/** 本人のふだんと比べた言い方だけにする。原因（ストレスなど）は名指ししない。 */
const AXIS_PHRASES: Record<AxisKind, Record<"down" | "up", string>> = {
  sleep: { down: "睡眠がふだんより短めなこと", up: "睡眠がふだんより長めなこと" },
  recovery: { down: "心拍の記録からみた回復の傾向がふだんより低めなこと", up: "心拍の記録からみた回復の傾向がふだんより高めなこと" },
  schedule: { down: "予定がほぼ埋まっていること", up: "予定にゆとりがあること" },
};

function axesNote(axes: ConditionAxes): string {
  const { direction, axes: kinds } = conditionDrivers(axes);
  if (direction === "level") return "";
  const phrases = kinds.map((kind) => AXIS_PHRASES[kind][direction]);
  return `目安を${direction === "down" ? "下げて" : "上げて"}いるのは、${phrases.join("と、")}。`;
}

function placeSource(plan: DayPlan): string {
  const reason = plan.blocks.find(b => b.where?.reason === "memory_suits" || b.where?.reason === "record_suits")?.where?.reason;
  return reason === "record_suits" ? "これまでの記録でよく進んでいた" : "本人が進めやすいと話していた";
}

function timePreferenceNote(plan: DayPlan): string {
  switch (plan.reasonKey) {
    case "time_suits_heavy": return "本人が進めやすいと話していた時間帯に重い作業を寄せる案にしてある。";
    case "time_suits_light": return "本人が進めやすいと話していた時間帯に軽い作業を寄せる案にしてある。";
    case "time_suits": return "本人が進めやすいと話していた時間帯に作業を寄せる案にしてある。";
    case "time_avoid": return "本人が進めにくいと話していた作業と時間帯の組み合わせを避けてある。";
    case "deadline_over_avoid": return "締切までに今日必要な作業を残すため、本人が進めにくいと話していた時間帯や場所にも作業を置く案にしてある。";
    case "place_suits_heavy": return `${placeSource(plan)}場所の空きに重い作業を寄せる案にしてある。`;
    case "place_suits_light": return `${placeSource(plan)}場所の空きに軽い作業を寄せる案にしてある。`;
    case "place_suits": return `${placeSource(plan)}場所の空きに作業を寄せる案にしてある。`;
    case "place_avoid": return "本人の話やこれまでの記録をもとに、進めにくい作業と場所の組み合わせを避けてある。";
    default: return "";
  }
}

function conditionNote(plan: DayPlan): string {
  if (!plan.hasConditionToday) {
    return "今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。" + (plan.pacing.eased ? EASED_NOTE : "");
  }
  const note = LEVEL_NOTE[plan.level] + (plan.axes ? axesNote(plan.axes) : "") + (plan.pacing.eased ? EASED_NOTE : "");
  if (plan.axes) return `${note}点数や測った値は口にせず、${CAUTION_NOTE}`;
  return plan.level === "low" ? note + CAUTION_NOTE : note;
}

function inCurrentGap(input: CallContextInput, focus: Block): boolean {
  const now = Date.parse(input.now);
  const window = input.currentWindow;
  return window !== undefined && window.start <= now && now <= focus.start
    && focus.end <= window.end;
}

function localDay(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}（${part("weekday")}）`;
}

function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

const PLACE_KIND_LABEL: Record<PlaceTag["kind"], string> = { home: "自宅", work: "学校・職場", away: "出先", other: "" };

/** 本人が付けた名前は、題名と同じく現行の同意があるときだけ渡す。種類だけなら同意がなくても言える。 */
function placeLabel(place: PlaceTag | undefined, includeNames: boolean): string {
  if (!place) return "";
  const name = includeNames ? place.name?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim() : "";
  return name || PLACE_KIND_LABEL[place.kind];
}

function fixedEvents({ plan, profile, timeZone }: CallContextInput) {
  const includeTitles = hasAIConsent(profile);
  const from = planDayStart(plan.date, timeZone);
  const until = planDayStart(addDays(plan.date, 1), timeZone);
  return plan.events.filter(event => !event.noTaskOnly).map(({ start, end, title, place }) => {
    const today = Date.parse(start) < until && Date.parse(end) > from;
    return { start, end, title: includeTitles && today ? title : "", place: today ? placeLabel(place, includeTitles) : "" };
  });
}

function fixedSchedule(input: CallContextInput): string {
  const fixed = fixedEvents(input);
  if (!fixed.length) return "今日の固定の予定はない";
  const { timeZone } = input;
  return fixed.map(({ start, end, title, place }) => {
    const time = `${clock(start, timeZone)}-${clock(end, timeZone)}`;
    const name = title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim();
    const label = name ? `${time} ${name}` : time;
    return place ? `${label}（${place}）` : label;
  }).join(" / ");
}

function callWork({ plan, tasks, kind }: CallContextInput) {
  const { next } = plan.decision;
  if (!("block" in next)) return { work: [], target: undefined };
  const selected = next.block;
  const agreed = kind === "nudge" && next.kind === "start" && selected.agreed
    ? tasks.find(task => task.id === selected.taskId) : undefined;
  const target = agreed?.planned_at ? { ...agreed, planned_at: agreed.planned_at } : undefined;
  const placed = new Map<string, PlacedBlock>();
  for (const block of plan.blocks) {
    if (block.kind !== "focus" || !block.stepId || placed.has(block.stepId)) continue;
    if (target && block.taskId !== target.id) continue;
    placed.set(block.stepId, block);
  }
  const first = placed.get(selected.actionId);
  placed.delete(selected.actionId);
  return { target, work: first ? [first, ...placed.values()] : [] };
}

export function callMemorySources(input: CallContextInput) {
  const { target, work } = callWork(input);
  const open = new Map(input.tasks.filter(task => task.status === "open" && !task.completed_at).map(task => [task.id, task]));
  const order = new Set([target?.id, ...(input.eveningTasks ?? []).map(task => task.id),
    ...work.map(block => block.taskId), ...open.keys()]);
  return {
    tasks: [...order].flatMap(id => id ? open.get(id) ?? [] : []),
    eventTitles: fixedEvents(input).map(event => event.title),
  };
}

function opening(input: CallContextInput, reason: ReturnType<typeof describeReason> | undefined, random: () => number,
  deferWork: boolean, hasPlaceOrTime: boolean, agreed: ReturnType<typeof callWork>["target"]): string {
  if (reason) return `${reason.fact}。${reason.question}`;
  const name = input.profile.display_name ? `${input.profile.display_name}さん、` : "";
  if (deferWork) return `${name}${agreed ? `「${agreed.title}」、` : ""}次に作業できる時間を一緒に決めよか？`;
  if (input.style === "reduce") return `${name}やることを少し絞ってみよか？`;
  if (input.kind === "nudge" && agreed) {
    if (hasPlaceOrTime) return `${name}「${agreed.title}」のことやねん。いまちょっと話せる？`;
    return `${name}${clock(agreed.planned_at, input.timeZone)}から「${agreed.title}」やるって決めてたやろ。次の1個、一緒に始めよか？`;
  }
  const line = MANUAL_OPENINGS[Math.floor(random() * MANUAL_OPENINGS.length)] ?? MANUAL_OPENINGS[0];
  return line.replace("{name}", () => name);
}

function callGoal(input: CallContextInput, taskId?: string, priority?: PriorityTask) {
  const { kind, style, tomorrowStart, eveningTasks = [] } = input;
  if (kind === "evening") {
    const first = eveningTasks.find(t => t.id === taskId);
    const candidates = first ? [first, ...eveningTasks.filter(t => t !== first)] : [];
    if (first || priority) return eveningGoal(candidates, nextDayLabel(input), tomorrowStart, priority);
  }
  if (!style || kind === "nudge" || (kind === "morning" && style === "confirm_all")) return GOALS[kind];
  const intro = kind === "morning" ? "今日の予定とタスクを短く確認する。" : "";
  const close = kind === "evening" ? "最後に就寝の時刻を確認する。" : "";
  const goal = style === "one_only" ? "次の1つだけ、始める時刻の合意を取って短く終える。"
    : style === "reduce" ? "数を減らすときも、締切が迫るタスクの次の1個は残す。残す行動と個数、開始時刻を一つずつ相談する。"
      : "予定とタスクを確かめ、今日は何個、どの行動を、何時から始めるかを1つずつ本人と合意する。";
  return intro + goal + close;
}

export function buildCallVariables(input: CallContextInput, random = Math.random): CallVariables {
  return buildCall(input, random).variables;
}

/** 通話に渡す値と、その通話で聞く「決めてほしいこと」の質問。聞くのは1件だけで、今日の案にあるタスクに限る。 */
export function buildCall(input: CallContextInput, random = Math.random): { variables: CallVariables; askedQuestionId?: string } {
  const { plan, timeZone } = input;
  const now = Date.parse(input.now);
  const at = (iso: string | number) => clock(new Date(iso).toISOString(), timeZone);
  const open = input.tasks.filter(t => t.status === "open" && !t.completed_at)
    .map(task => ({ task, actions: taskActions(task) })).filter(t => t.actions.length);
  const risks = new Map((input.deadlineRisks ?? deadlineRisks(input.tasks, plan.decision, plan.spread ?? [], plan.date, now, timeZone))
    .map(r => [r.taskId, r]));
  const urgent = open.flatMap(({ task, actions }) => {
    const risk = risks.get(task.id);
    if (!task.due_at || !risk || (risk.level !== "tight" && risk.level !== "behind")) return [];
    const hasStart = !!task.planned_at && Date.parse(task.planned_at) > now;
    return [{ task, actions, risk, due: Date.parse(task.due_at), hasStart }];
  }).sort((a, b) => a.due - b.due || a.task.id.localeCompare(b.task.id, "en"));
  const { work, target } = callWork(input);
  const proposedNudge = input.kind === "nudge" && !target && plan.decision.next.kind === "start";
  const reason = input.kind === "manual" || (input.kind === "nudge" && !proposedNudge)
    ? undefined : chooseCallReason(input, open, work);
  const subject = reason?.taskId ? work.find(b => b.taskId === reason.taskId) : undefined;
  const count = input.style === "one_only" ? 1 : input.style === "reduce" ? Math.min(2, Math.ceil(work.length / 2)) : work.length;
  const focus = work.slice(0, count);
  const taskTitle = new Map(input.tasks.map((task) => [task.id, task.title]));
  const includeNames = hasAIConsent(input.profile);
  const where = (block: PlacedBlock) => {
    const label = placeLabel(block.where, includeNames);
    return label ? `${label}で ` : "";
  };
  const proposals = focus.map(block => {
    const action = `${taskTitle.get(block.taskId ?? "") ?? ""}「${block.title}」`;
    const lead = block === focus[0] ? `今日は${String(focus.length)}個の案。次は` : "";
    const minutes = (block.end - block.start) / 60_000;
    return `${lead}${at(block.start)} ${where(block)}${action}${minutes === 25 ? "" : `（${String(minutes)}分）`}`;
  });
  if (!focus.length && reason?.kind === "empty" && reason.agreedAt && reason.title) {
    proposals.push(`開始時刻は合意済み: ${reason.title}`);
  }
  const deferWork = (input.kind === "checkin" || input.kind === "nudge")
    && (plan.decision.next.kind !== "start" || !work.length);
  const memory = selectCallMemories(input);
  const later = deferWork || (input.kind === "checkin" && (!subject || !inCurrentGap(input, subject)));
  const openingReason = reason && describeReason(reason, input, later ? "later" : memory.hasPlaceOrTime ? "place" : undefined);
  const mainTask = urgent.find(p => p.task.id === reason?.taskId);
  let goal = deferWork ? "いまの作業は提案せず、次に作業できる時刻だけを一緒に決める。"
    : proposedNudge ? GOALS.checkin : callGoal(input, reason?.taskId, mainTask);
  if (openingReason) goal += `今回の用件は一つ。${openingReason.fact}。${openingReason.decision}`;
  let askedQuestionId: string | undefined;
  if (input.kind === "morning" || input.kind === "manual") {
    const placed = new Set(focus.flatMap(block => block.taskId ? [block.taskId] : []));
    const when = input.kind === "manual" ? "本人の用件を優先し、計画の相談になったら" : "今日の案を話すとき、";
    const decision = [...placed].flatMap(taskId => (input.decisionQuestions ?? []).filter(q => q.taskId === taskId))
      .find(q => !reason || q.taskId === reason.taskId);
    const questions = (input.taskQuestions ?? []).filter(q => taskTitle.has(q.taskId) && (!reason || q.taskId === reason.taskId));
    const selected = decision ? undefined : chooseTaskQuestion(questions, now, placed);
    if (decision) {
      askedQuestionId = decision.id;
      const choices = decision.options.map(option => `「${option}」`).join("");
      goal += `${when}「${taskTitle.get(decision.taskId) ?? ""}」について決めてほしいことが一つ。「${decision.question}」と一度だけ聞き、${choices}から選んでもらう。`
        + "選択肢に無い答えもそのまま受け取る。答えを短く復唱して確かめ、答えがなければ深追いしない。";
    }
    if (selected) {
      const proposed = focus.filter(block => block.taskId === selected.taskId);
      const first = proposed[0];
      const question = selected.gap === "breakdown" ? "最初の行動をもう一段分けよか。まず何を扱う作業か、確認してええ？"
        : selected.gap !== "count" ? selected.question : first
          ? `このタスクは今日${String(proposed.length)}個の案。次の1個は「${first.title}」を${at(first.start)}から。今日はこの数でいけそう？`
          : "今日はこのタスクを置いていない。締切までに入る時間を一緒に探そか？";
      goal += `${when}「${taskTitle.get(selected.taskId) ?? ""}」について未確認なら一度だけ。${question}答えに合わせて今日の案を直し、合意を待つ。`;
    }
  }
  if (input.kind === "morning" && plan.proposedRest) {
    const { start, end } = plan.proposedRest;
    const minutes = (Date.parse(end) - Date.parse(start)) / 60_000;
    const rest = `休息の案: ${at(start)} から${String(minutes)}分（1回だけ提案）`;
    if (input.style === "one_only" && proposals.length) goal += `作業とは別に、${rest}。本人が受け入れたときだけ拾う。`;
    else proposals.push(rest);
  }
  if (input.missedCall && input.kind !== "nudge") {
    const { weekday, kind } = input.missedCall;
    const label = missedLabel(weekday, kind);
    goal += `${label}の電話に出られなかったので、責めずに理由を1回だけ軽く聞き、答えてくれたら「${label}は何時ごろなら出やすい？」と希望も1回だけ聞く。すでに話したことは聞き直さず、答えがなければ深追いしない。`;
  }
  if (proposals.length === 0) proposals.push("いまの空き時間に置ける作業はない");
  const today = localDate(now, timeZone);
  const monthDay = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" });
  const variables: CallVariables = {
    call_kind: input.kind,
    call_goal: goal,
    opening_line: opening(input, openingReason, random, deferWork, memory.hasPlaceOrTime, target),
    user_name: input.profile.display_name,
    now_local: clock(input.now, timeZone),
    today_local: localDay(input.now, timeZone),
    condition_note: conditionNote(plan) + timePreferenceNote(plan),
    schedule: fixedSchedule(input),
    proposed_plan: proposals.join(" / "),
    deadline_risk: urgent.slice(0, MAX_DEADLINE_NOTES).map(({ task, actions, due, risk }) => {
      const title = safeTaskTitle(task.title);
      const outlook = plan.decision.outlooks.find(o => o.taskId === task.id);
      if (outlook?.outlook === "overdue") return `${title}: 締切を過ぎている`;
      if (risk.shortageMinutes) return `${title}: 締切までに${String(risk.shortageMinutes)}分不足`;
      if (!risk.projection) return `${title}: 締切までの余白が少ない`;
      const { todayActions, remainingOnEve } = risk.projection;
      const condition = todayActions > 0 ? `今日の${String(todayActions)}個を見送り、明日から案どおり進めると` : "今の配分では";
      return `${title}: 締切 ${monthDay.format(due)}、残り${String(actions.length)}個。`
        + `${condition}、締切前日に${String(remainingOnEve)}個残る見込み。`;
    }).join(" / ") || "締切が迫っているものはない",
    open_tasks: open.length > 0
      ? open.map(({ task, actions }) => {
        const due = task.due_at ? `締切 ${monthDay.format(new Date(task.due_at))}` : "締切なし";
        const start = task.planned_at ? Date.parse(task.planned_at) : NaN;
        const agreed = Number.isFinite(start) && localDate(start, timeZone) >= today
          ? `${monthDay.format(start)} ${at(start)} から、` : "";
        const count = knownActionCount(task, actions) ? `残り${String(actions.length)}個` : "量は未確認";
        return `${task.title}（${agreed}${due}、${count}、次は「${actions[0]?.title ?? task.title}」${task.goal ? `、ゴール: ${task.goal}` : ""}）`;
      }).join(" / ")
      : "登録されたタスクはない",
    categories: input.categories.join("、") || "未設定",
    bedtime: at(plan.bedtimeAt),
    memory: memory.text,
    task_kinds: taskKindsForCall(),
    task_weights: taskWeightsText(input.taskWeights, false) || "まだない",
  };
  return { variables, askedQuestionId };
}
