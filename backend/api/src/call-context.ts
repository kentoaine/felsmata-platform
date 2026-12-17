import { addDays, chooseTaskQuestion, conditionDrivers, FOCUS_MS, localDate, nextAction, planDayStart, type AxisKind, type Block, type ConditionAxes } from "@felsmata/rhythm";
import { selectCallMemories } from "./call-memories";
import type { CurrentWeight } from "./call-weight";
import type { CallPlanContext, DayPlan } from "./day-plan";
import { eveningGoal, type eveningCandidates } from "./evening";
import type { CallStyle } from "./call-style";
import type { CallKind, MemoryRow, ProfileRow, PlanningTask } from "./models";
import { missedLabel, type MissedCall } from "./ring-history";
import { hasAIConsent } from "./routes/profile";
import { taskActions } from "./task-actions";
import { taskKindsForCall, taskWeightsText } from "./task-kind-text";

export interface CallContextInput extends Partial<CallPlanContext> {
  kind: CallKind;
  style?: CallStyle;
  missedCall?: MissedCall;
  now: string;
  timeZone: string;
  profile: ProfileRow;
  plan: DayPlan;
  eveningTasks?: ReturnType<typeof eveningCandidates>;
  tasks: PlanningTask[];
  categories: string[];
  recentSummaries: string[];
  memories: MemoryRow[];
  relatedFacts?: MemoryRow[];
  localMemories: string[];
  /** 本人が通話で決めた、類型ごとの進め方。 */
  taskWeights: CurrentWeight[];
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
  categories: string;
  bedtime: string;
  memory: string;
  task_kinds: string;
  task_weights: string;
}

const CHECKIN_MAX_LEAD_MS = 30 * 60_000;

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
  evening: "今日できたことを確かめ、続きがあれば次に取り組む時刻を相談し、就寝の時刻を確認して早めに切り上げる。",
  checkin: "いまの空き時間に何を1つやるかを決めて、すぐ始められる状態にする。",
  nudge: "合意した時刻を過ぎてもまだ始めていないタスクを、いまの場所と時間帯に向くなら次の行動を1個だけ提案する。いま無理なら次に取り組む時刻を相談する。",
  manual: "本人の用件を聞き、計画を相談するなら、今日は何個、どの行動を、何時から始めるかを一緒に決める。",
};

const LEVEL_NOTE = { low: "今日の余裕の目安は低め。", steady: "今日の余裕の目安はいつもどおり。", good: "今日の余裕の目安は高め。" } as const;
const DEFER_NOTE = "休憩を長めに取り、重い作業は後半に置く案にしてある（締切が48時間以内のものは動かしていない）。";
const REST_NOTE = "休憩を長めに取りながら進める案にしてある。";
const EASED_NOTE = "集中を4回までにし、休憩を長めに取る案にしてある。理由は説明しない。";
const CAUTION_NOTE = "あくまで目安として伝え、体調やその原因は断定しない。";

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

function proposalNote(plan: DayPlan): string {
  const axes = plan.axes ?? {};
  const deferred = plan.reasonKey === "low_heavy_later" || plan.reasonKey === "sleep_heavy_later";
  const restful = plan.level === "low" || axes.sleep === "low" || axes.recovery === "low";
  const pace = deferred ? DEFER_NOTE
    : plan.reasonKey === "good_heavy_morning" ? "重い作業を前半に寄せる案にしてある。"
      : restful ? REST_NOTE : "";
  return pace + (axes.schedule === "low" ? "予定が詰まっているので、集中の回数を少なめにしてある。" : "")
    + (plan.pacing.eased ? EASED_NOTE : "");
}

function timePreferenceNote(plan: DayPlan): string {
  switch (plan.reasonKey) {
    case "time_suits_heavy": return "本人が進めやすいと話していた時間帯に重い作業を寄せる案にしてある。";
    case "time_suits_light": return "本人が進めやすいと話していた時間帯に軽い作業を寄せる案にしてある。";
    case "time_suits": return "本人が進めやすいと話していた時間帯に作業を寄せる案にしてある。";
    case "time_avoid": return "本人が進めにくいと話していた作業と時間帯の組み合わせを避けてある。";
    case "deadline_over_avoid": return "締切が48時間以内の作業を今日に残すため、本人が進めにくいと話していた時間帯にも作業を置く案にしてある。";
    default: return "";
  }
}

function conditionNote(plan: DayPlan): string {
  if (!plan.hasConditionToday) {
    return "今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。" + (plan.pacing.eased ? EASED_NOTE : "");
  }
  const note = LEVEL_NOTE[plan.level] + (plan.axes ? axesNote(plan.axes) : "") + proposalNote(plan);
  if (plan.axes) return `${note}点数や測った値は口にせず、${CAUTION_NOTE}`;
  return plan.level === "low" ? note + CAUTION_NOTE : note;
}

function inCurrentGap(input: CallContextInput, focus: Block): boolean {
  const now = Date.parse(input.now);
  const window = input.currentWindow;
  return window !== undefined && window.start <= now && now <= focus.start
    && focus.start - now <= CHECKIN_MAX_LEAD_MS && focus.end <= window.end;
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

function fixedEvents({ plan, profile, timeZone }: CallContextInput) {
  const includeTitles = hasAIConsent(profile);
  const from = planDayStart(plan.date, timeZone);
  const until = planDayStart(addDays(plan.date, 1), timeZone);
  return plan.events.filter(event => !event.noTaskOnly).map(({ start, end, title }) => ({
    start, end, title: includeTitles && Date.parse(start) < until && Date.parse(end) > from ? title : "",
  }));
}

function fixedSchedule(input: CallContextInput): string {
  const fixed = fixedEvents(input);
  if (!fixed.length) return "今日の固定の予定はない";
  const { timeZone } = input;
  return fixed.map(({ start, end, title }) => {
    const time = `${clock(start, timeZone)}-${clock(end, timeZone)}`;
    const name = title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim();
    return name ? `${time} ${name}` : time;
  }).join(" / ");
}

const NUDGE_LOOKBACK_MS = 60 * 60_000;
const NUDGE_LOOKAHEAD_MS = 10 * 60_000;

/** 取りかかりの電話の相手のタスク。いまの1時間前から10分後までに始めると合意した、いちばん近いもの。 */
function agreedTask(input: CallContextInput): (PlanningTask & { planned_at: string }) | undefined {
  const now = Date.parse(input.now);
  const candidates = input.tasks
    .flatMap(task => task.planned_at && task.status === "open" && !task.completed_at && taskActions(task).length
      ? [{ ...task, planned_at: task.planned_at, plannedAt: Date.parse(task.planned_at),
        taskId: task.id, dueAt: task.due_at ? Date.parse(task.due_at) : null }] : [])
    .filter((task) => {
      const at = Date.parse(task.planned_at);
      return at >= now - NUDGE_LOOKBACK_MS && at <= now + NUDGE_LOOKAHEAD_MS;
    });
  return nextAction(candidates, now);
}

function callWork(input: CallContextInput) {
  const target = input.kind === "nudge" ? agreedTask(input) : undefined;
  const work = input.plan.blocks.filter((block) => block.kind === "focus" && (!target || block.taskId === target.id));
  const index = work.findIndex(b => b.stepId && b.stepId === input.plan.nextAction?.nodeId && b.taskId === input.plan.nextAction.taskId);
  if (index > 0 && input.kind !== "checkin") work.unshift(...work.splice(index, 1));
  return { target, work };
}

export function titleKey(title: string): string {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

export function callMemoryTitles(input: CallContextInput): string[] {
  const { target, work } = callWork(input);
  const open = new Map(input.tasks.filter(task => task.status === "open" && !task.completed_at).map(task => [task.id, task.title]));
  const first = [target?.id, ...(input.eveningTasks ?? []).map(task => task.id), work[0]?.taskId];
  const names = (ids: (string | undefined)[]) => ids.flatMap(id => id ? open.get(id) ?? [] : []);
  return [
    ...names(first),
    ...fixedEvents(input).map(event => event.title),
    ...names(work.slice(1).map(block => block.taskId)),
    ...open.values(),
  ];
}

function nextDayLabel(input: CallContextInput) {
  return localDate(Date.parse(input.now), input.timeZone) === input.plan.date ? "明日" : "起きたあと";
}

function opening(input: CallContextInput, firstFocus: string | null, random: () => number, deferWork: boolean, hasPlaceOrTime: boolean): string {
  const name = input.profile.display_name ? `${input.profile.display_name}さん、` : "";
  if (deferWork) return `${name}次に作業できる時間を一緒に決めよか？`;
  if (input.style === "reduce") {
    const greeting = input.kind === "morning" ? "おはよう。" : input.kind === "evening" ? "おつかれさん。" : "";
    return `${name}${greeting}やることを少し絞ってみよか？`;
  }
  switch (input.kind) {
    case "morning":
      return firstFocus && !hasPlaceOrTime
        ? `${name}おはよう。今日は${firstFocus}から始める案を作ったで。聞いてくれる？`
        : `${name}おはよう。今日の予定を見て案を作ったで。聞いてくれる？`;
    case "evening":
      return `${name}おつかれさん。今日の分を一緒に確かめて、${nextDayLabel(input)}どこに置くか決めよか。`;
    case "nudge": {
      const agreed = agreedTask(input);
      if (hasPlaceOrTime) return `${name}決めてた時間やで。いまちょっと話せる？`;
      return agreed
        ? `${name}${clock(agreed.planned_at, input.timeZone)}から「${agreed.title}」やるって決めてたやろ。次の1個、一緒に始めよか？`
        : `${name}決めてた時間過ぎてるで。次の1個、始めよか？`;
    }
    case "checkin":
      if (hasPlaceOrTime) return `${name}いまちょっと空いてるやん。このあとの相談しよか？`;
      return firstFocus ? `${name}いまちょっと空いてるやん。${firstFocus}を1個だけ進めへん？` : `${name}いまちょっと空いてるやん。1つだけ進めへん？`;
    case "manual": {
      const line = MANUAL_OPENINGS[Math.floor(random() * MANUAL_OPENINGS.length)] ?? MANUAL_OPENINGS[0];
      return line.replace("{name}", () => name);
    }
  }
}

function callGoal(input: CallContextInput) {
  const { kind, style, eveningTasks, tomorrowStart } = input;
  if (kind === "evening" && eveningTasks?.length) return eveningGoal(eveningTasks, nextDayLabel(input), tomorrowStart);
  if (!style || kind === "nudge" || (kind === "morning" && style === "confirm_all")) return GOALS[kind];
  const intro = kind === "morning" ? "今日の予定とタスクを短く確認する。" : "";
  const close = kind === "evening" ? "最後に就寝の時刻を確認する。" : "";
  const goal = style === "one_only" ? "次の1つだけ、始める時刻の合意を取って短く終える。"
    : style === "reduce" ? "数を減らす提案から入り、何個に絞るか、残す行動と開始時刻の合意を取る。"
      : "予定とタスクを確かめ、今日は何個、どの行動を、何時から始めるかを1つずつ本人と合意する。";
  return intro + goal + close;
}

export function buildCallVariables(input: CallContextInput, random = Math.random): CallVariables {
  const { plan, timeZone } = input;
  const at = (iso: string | number) => clock(new Date(iso).toISOString(), timeZone);
  const { work } = callWork(input);
  const focus = input.style === "one_only" ? work.slice(0, 1)
    : input.style === "reduce" ? work.slice(0, Math.min(2, Math.ceil(work.length / 2))) : work;
  const taskTitle = new Map(input.tasks.map((task) => [task.id, task.title]));
  const proposals = focus.map((block, index) => {
    const lead = index === 0 ? `今日は${String(focus.length)}個の案。次は` : "";
    return `${lead}${at(block.start)} ${taskTitle.get(block.taskId ?? "") ?? ""}「${block.title}」`;
  });
  const now = Date.parse(input.now);
  const deferWork = (input.kind === "checkin" || input.kind === "nudge") && plan.events.some((event) =>
    event.noTaskOnly && Date.parse(event.start) < now + FOCUS_MS && Date.parse(event.end) > now);
  let goal = deferWork ? "いまの作業は提案せず、次に作業できる時刻だけを一緒に決める。" : callGoal(input);
  if (input.kind === "morning" || input.kind === "manual") {
    const placed = new Set(focus.flatMap(block => block.taskId ? [block.taskId] : []));
    const candidates = (input.taskQuestions ?? []).filter(q => taskTitle.has(q.taskId)
      && ((input.style !== "one_only" && input.style !== "reduce") || placed.has(q.taskId)));
    const selected = chooseTaskQuestion(candidates, now, placed);
    if (selected) {
      const when = input.kind === "manual" ? "本人の用件を優先し、計画の相談になったら" : "今日の案を話すとき、";
      const proposed = focus.filter(block => block.taskId === selected.taskId);
      const first = proposed[0];
      const question = selected.gap !== "count" ? selected.question : first
        ? `このタスクは今日${String(proposed.length)}個の案。次の1個は「${first.title}」を${at(first.start)}から。今日はこの数でいけそう？`
        : "今日はこのタスクを置いていない。締切に向けて、どこに入れよか？";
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
  const first = focus[0];
  const firstFocus = first && (input.kind !== "checkin" || inCurrentGap(input, first))
    ? `${at(first.start)}に「${taskTitle.get(first.taskId ?? "") ?? first.title}」` : null;
  const memory = selectCallMemories(input);
  const open = input.tasks.filter(t => t.status === "open" && !t.completed_at)
    .map(task => ({ task, actions: taskActions(task) })).filter(t => t.actions.length);
  const today = localDate(now, timeZone);
  const monthDay = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" });
  return {
    call_kind: input.kind,
    call_goal: goal,
    opening_line: opening(input, firstFocus, random, deferWork, memory.hasPlaceOrTime),
    user_name: input.profile.display_name,
    now_local: clock(input.now, timeZone),
    today_local: localDay(input.now, timeZone),
    condition_note: conditionNote(plan) + timePreferenceNote(plan),
    schedule: fixedSchedule(input),
    proposed_plan: proposals.join(" / "),
    open_tasks: open.length > 0
      ? open.map(({ task, actions }) => {
        const due = task.due_at ? `締切 ${monthDay.format(new Date(task.due_at))}` : "締切なし";
        const start = task.planned_at ? Date.parse(task.planned_at) : NaN;
        const agreed = Number.isFinite(start) && localDate(start, timeZone) >= today
          ? `${monthDay.format(start)} ${at(start)} から、` : "";
        return `${task.title}（${agreed}${due}、残り${String(actions.length)}個、次は「${actions[0]?.title ?? task.title}」${task.goal ? `、ゴール: ${task.goal}` : "、ゴール未設定"}）`;
      }).join(" / ")
      : "登録されたタスクはない",
    categories: input.categories.join("、") || "未設定",
    bedtime: at(plan.bedtimeAt),
    memory: memory.text,
    task_kinds: taskKindsForCall(),
    task_weights: taskWeightsText(input.taskWeights, false) || "まだない",
  };
}
