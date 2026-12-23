import { addDays, conditionDrivers, localDate, planDayStart, type AxisKind, type ConditionAxes } from "@felsmata/rhythm";
import { hasAIConsent } from "./ai-consent";
import { deadlineRisks } from "./deadline-risk";
import { selectCallMemories } from "./call-memories";
import { contextText, type ContextItem } from "./context-items";
import { canQuoteTask, subject } from "./question-text";
import type { CurrentWeight } from "./call-weight";
import type { CallPlanContext, DayPlan } from "./day-plan";
import type { PlaceTag } from "./place-preferences";
import type { CallKind, MemoryRow, ProfileRow, PlanningTask } from "./models";
import { knownActionCount, taskActions } from "./task-actions";
import { taskKindsForCall, taskWeightsText } from "./task-kind-text";

export { titleKey } from "./task-actions";

export interface CallContextInput extends Partial<CallPlanContext> {
  kind: CallKind;
  now: string;
  timeZone: string;
  profile: ProfileRow;
  plan: DayPlan;
  tasks: PlanningTask[];
  categories: string[];
  recentSummaries: string[];
  memories: MemoryRow[];
  relatedMemories?: MemoryRow[];
  localMemories: string[];
  /** 本人が通話で決めた、類型ごとの進め方。 */
  taskWeights: CurrentWeight[];
  /** はじめての通話で、合っているかを声で確かめる候補。 */
  interview?: ContextItem[];
}

/** ElevenLabs のエージェントに通話ごとに渡す値。プロンプトの {{名前}} と対応する。 */
export interface CallVariables {
  call_kind: string;
  call_goal: string;
  opening_line: string;
  question_text: string;
  question_options: string;
  interview: string;
  next_action: string;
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
  "{name}聞いてるで。",
  "{name}思いついた順でええよ。",
  "{name}話せるところからでええで。",
  "{name}ゆっくりでええよ。",
  "もしもし、{name}聞いてるで。",
  "{name}まとまってなくてもええよ。",
] as const;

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

export function callMemorySources(input: CallContextInput) {
  const { next, question } = input.plan.decision;
  const open = new Map(input.tasks.filter(task => task.status === "open" && !task.completed_at).map(task => [task.id, task]));
  const order = new Set([question?.taskId, "block" in next ? next.block.taskId : undefined,
    ...input.plan.decision.blocks.map(block => block.taskId), ...open.keys()]);
  return {
    tasks: [...order].flatMap(id => id ? open.get(id) ?? [] : []),
    eventTitles: fixedEvents(input).map(event => event.title),
  };
}

function safeTaskTitle(title: string) {
  return canQuoteTask(title) ? title : "タスク";
}

function calledName({ display_name: name }: ProfileRow) {
  return name && contextText(name) && !/[？。！!?]/u.test(name) ? name + "さん、" : "";
}

function listeningLine(profile: ProfileRow, value: number) {
  const line = MANUAL_OPENINGS[Math.floor(value * MANUAL_OPENINGS.length)] ?? MANUAL_OPENINGS[0];
  return line.replace("{name}", () => calledName(profile));
}

export function callQuestion(plan: DayPlan, now: number) {
  const q = plan.decision.question;
  return q?.contact && (q.expiresAt === undefined || q.expiresAt > now) ? q : undefined;
}

function interviewOpening(profile: ProfileRow, [first]: ContextItem[]) {
  return first && `もしもし、${calledName(profile)}聞いてることが合ってるか、少しだけ確かめさせてな。まず「${first.statement}」、これで合ってる？`;
}

export function buildCallVariables(input: CallContextInput, random = Math.random): CallVariables {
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
    return [{ task, actions, risk, due: Date.parse(task.due_at) }];
  }).sort((a, b) => a.due - b.due || a.task.id.localeCompare(b.task.id, "en"));
  const interview = input.interview ?? [];
  const question = interview.length ? undefined : callQuestion(plan, now);
  const { next } = plan.decision;
  let nextAction = "なし";
  let proposed = "いまの空き時間に置ける作業はない";
  if ("block" in next) {
    const block = next.block;
    const minutes = String((block.end - block.start) / 60_000) + "分";
    const title = subject(block.title);
    const task = input.tasks.find(t => t.id === block.taskId);
    const slot = plan.blocks.find(b => b.stepId === block.actionId && b.start === block.start);
    const where = placeLabel(slot?.where, hasAIConsent(input.profile));
    nextAction = `${at(block.start)}から${title}（${minutes}）`;
    proposed = `次は${at(block.start)} ${where ? where + "で " : ""}${task ? safeTaskTitle(task.title) : ""}${title}（${minutes}）`;
  } else if (next.kind === "rest") nextAction = at(next.until) + "まで休憩";
  else if (next.kind === "wind_down") nextAction = "寝る準備";
  const today = localDate(now, timeZone);
  const monthDay = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" });
  return {
    call_kind: input.kind,
    call_goal: interview.length ? "はじめての通話。聞いていることが合っているかを確かめてから、本人の話を聞く。"
      : question ? "1つだけ確かめる。選んだ答えの結果を伝える。" : "頭の中を話す。本人の話を聞く。",
    opening_line: interviewOpening(input.profile, interview) ?? question?.text ?? listeningLine(input.profile, input.kind === "manual" ? random() : 0),
    question_text: question?.text ?? "なし",
    question_options: JSON.stringify(question?.options.map(({ label, outcome }) => ({ label, outcome })) ?? []),
    interview: interview.map((item, index) => `${String(index + 1)}. ${item.statement}`).join(" / ") || "なし",
    next_action: nextAction,
    user_name: input.profile.display_name,
    now_local: clock(input.now, timeZone),
    today_local: localDay(input.now, timeZone),
    condition_note: conditionNote(plan) + timePreferenceNote(plan),
    schedule: fixedSchedule(input),
    proposed_plan: proposed,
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
    memory: selectCallMemories(input),
    task_kinds: taskKindsForCall(),
    task_weights: taskWeightsText(input.taskWeights, false) || "まだない",
  };
}
