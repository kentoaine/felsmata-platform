import { localDate, localMinuteOfDay, planDayStart, taskKindSpec, type Outlook } from "@felsmata/rhythm";
import { hasAIConsent } from "../ai/ai-consent";
import { MAX_DEADLINE_NOTES, type RestForecast } from "./call-rest-forecast";
import { selectCallMemories, type KnownForCall } from "./call-memories";
import { MINUTE } from "../planning/day-projection";
import { deadlineRisks } from "../planning/deadline-risk";
import { canSendToSarashina } from "../ai/sarashina";
import { canQuoteTask, clockTime, subject } from "../planning/question-text";
import { compact, spokenWindow } from "../planning/placement-rule";
import { isTaskKind } from "../tasks/task-plan";
import type { Question } from "../planning/day-questions";
import type { CurrentWeight } from "./call-weight";
import type { CallPlanContext, DayPlan, DayPlanInput, SpreadItem } from "../planning/day-plan";
import type { PlaceTag } from "../planning/place-preferences";
import type { CallKind, MemoryRow, ProfileRow, PlanningTask } from "../models";
import { knownActionCount, taskActions } from "../tasks/task-actions";
import { taskKindsForCall, taskWeightsText } from "../tasks/task-kind-text";

export interface CallContextInput extends Partial<CallPlanContext> {
  kind: CallKind;
  now: string;
  timeZone: string;
  profile: ProfileRow;
  plan: DayPlan;
  calendarUnconfirmed?: boolean;
  declined?: DayPlanInput["declined"];
  tasks: PlanningTask[];
  categories: string[];
  recentSummaries: string[];
  memories: MemoryRow[];
  relatedMemories?: MemoryRow[];
  known?: KnownForCall;
  localMemories: string[];
  /** 本人が通話で決めた、類型ごとの進め方。 */
  taskWeights: CurrentWeight[];
}

/** ElevenLabs のエージェントに通話ごとに渡す値。プロンプトの {{名前}} と対応する。 */
export interface CallVariables {
  call_kind: string;
  call_goal: string;
  opening_line: string;
  question_text: string;
  question_options: string;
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

const DATE_ONLY_MINUTE = 23 * 60 + 59;

export const MANUAL_OPENINGS = [
  "聞いとるよ。",
  "思いついた順でええよ。",
  "話せるとこからでええよ。",
  "ゆっくりでええよ。",
  "もしもし、聞いとるよ。",
  "まとまってなくてもええよ。",
] as const;

const LEVEL_NOTE = { low: "今日の余裕の目安は低め。", steady: "今日の余裕の目安はいつもどおり。", good: "今日の余裕の目安は高め。" } as const;
const EASED_NOTE = "今日の集中の上限を抑えてある。理由は説明しない。";
const CAUTION_NOTE = "余裕の目安や理由も話さず、体調やその原因は断定しない。";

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
  if (plan.capacity) return LEVEL_NOTE[plan.capacity.level] + CAUTION_NOTE;
  if (!plan.hasConditionToday) {
    return "今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。" + (plan.pacing.eased ? EASED_NOTE : "");
  }
  const note = LEVEL_NOTE[plan.level] + (plan.pacing.eased ? EASED_NOTE : "");
  return plan.axes || plan.level === "low" ? note + CAUTION_NOTE : note;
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

export function placeChange(kind: string, minutes: number) {
  const label = Object.entries(PLACE_KIND_LABEL).find(([key]) => key === kind)?.[1];
  const extra = "、今日にあと" + String(minutes) + "分";
  return label === undefined ? "作業場所を変えて" + extra + "取れたら、" : (label || "その他の場所") + "でやると" + extra + "取れるよ。";
}

export function deadlineWindow(row: Outlook, now: number) {
  const time = row.dueAt - now;
  if (time <= 0 || time >= row.remainingMinutes * MINUTE) return;
  const available = time < MINUTE ? "1分未満" : String(Math.floor(time / MINUTE)) + "分";
  return "締切まであと" + available + "で、作業は" + String(row.remainingMinutes) + "分かかる見込みやよ。";
}

function fixedSchedule({ plan, timeZone, calendarUnconfirmed }: CallContextInput): string {
  return plan.events.filter(event => !event.noTaskOnly)
    .map(({ start, end }) => `${clock(start, timeZone)}-${clock(end, timeZone)}`)
    .join(" / ") || (calendarUnconfirmed ? "カレンダーの予定は未確認" : "今日の時間指定の予定はない");
}

export function callPrivacyFilter({ profile, plan }: CallContextInput) {
  const key = (value: string) => compact(value).replace(/[\p{Cc}\p{Cf}]/gu, "").toLowerCase();
  const names = [profile.display_name, ...plan.events.flatMap(event => [event.title, event.place?.name ?? ""]),
    ...plan.blocks.map(block => block.where?.name ?? "")].map(key).filter(Boolean);
  return (text: string) => {
    const value = key(text);
    return !names.some(name => value.includes(name));
  };
}

function callText(input: CallContextInput) {
  const { memories, relatedMemories, recentSummaries, localMemories, known } = input;
  const withoutNames = callPrivacyFilter(input);
  const allowed = (text: string) => withoutNames(text) && canSendToSarashina(text);
  return {
    canShare: (text: string) => allowed(text) && canQuoteTask(text),
    subject: (title: string) => allowed(title) ? subject(title) : "作業",
    memory: selectCallMemories({
      known,
      memories: memories.filter(item => withoutNames(item.body)),
      relatedMemories: relatedMemories?.filter(item => withoutNames(item.body)),
      recentSummaries: recentSummaries.filter(withoutNames),
      localMemories: localMemories.filter(withoutNames),
    }),
  };
}

export function callMemorySources(input: CallContextInput): { tasks: PlanningTask[]; eventTitles: string[] } {
  const { next, question } = input.plan.decision;
  const open = new Map(input.tasks.filter(task => task.status === "open" && !task.completed_at).map(task => [task.id, task]));
  const order = new Set([question?.taskId, "block" in next ? next.block.taskId : undefined,
    ...input.plan.decision.blocks.map(block => block.taskId), ...open.keys()]);
  return {
    tasks: [...order].flatMap(id => id ? open.get(id) ?? [] : []),
    eventTitles: [],
  };
}

function listeningLine(value: number) {
  return MANUAL_OPENINGS[Math.floor(value * MANUAL_OPENINGS.length)] ?? MANUAL_OPENINGS[0];
}

export function callQuestion(plan: DayPlan, now: number) {
  const q = plan.decision.question;
  return q?.contact && (q.expiresAt === undefined || q.expiresAt > now) ? q : undefined;
}

function spokenQuestion(q: Question, { plan, tasks, timeZone, now }: CallContextInput, text: ReturnType<typeof callText>) {
  if (q.topic === "context") {
    const when = q.text.replace(/^(?:「[^」]*」|作業)と聞いたけど、/u, "");
    return when.replace(/を空ける？$/u, "は空けとく？");
  }
  if (q.topic === "evening") {
    const [from, to] = spokenWindow(q.text.replace(/「[^」]*」/gu, ""));
    if (from === undefined || to === undefined) return;
    return `${clockTime(from)}から${clockTime(to)}、予定ある？`;
  }
  const task = tasks.find(item => item.id === q.taskId);
  if (!task) return;
  const name = text.subject(task.title);
  if (q.topic === "shortage") {
    const row = plan.decision.outlooks.find(item => item.taskId === task.id);
    if (row?.outlook === "overdue") return `${name}、締切を過ぎとるよ。どうしよか？`;
    if (row?.outlook !== "short" || row.shortageMinutes <= 0) return;
    const timing = row.shortageMinutes >= row.remainingMinutes && deadlineWindow(row, Date.parse(now));
    if (timing) return name + "、" + timing + "どうしよか？";
    return `${name}、余裕をみると締切までに${String(row.shortageMinutes)}分足りん見込み。どうしよか？`;
  }
  if (q.options.some(option => option.id.startsWith("due-"))) {
    if (!task.due_at) return `${name}、締切の日は決まっとる？`;
    const due = Date.parse(task.due_at);
    const date = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "long", day: "numeric" }).format(due);
    const minute = localMinuteOfDay(due, timeZone);
    return `${name}の締切は${date}${minute === DATE_ONLY_MINUTE ? "" : clockTime(minute)}。変更ある？`;
  }
  if (q.options.some(option => option.id.startsWith("first-"))) {
    const { next } = plan.decision;
    if ("block" in next && next.block.taskId === task.id) return `${text.subject(next.block.title)}からでええ？`;
    return `${name}、どこからにしよか？`;
  }
  if (task.quantity && isTaskKind(task.kind)) {
    const unit = task.kind === "exam" ? "回分" : taskKindSpec(task.kind).unit;
    return `${name}は${String(task.quantity)}${unit}の案でええ？`;
  }
  return text.canShare(q.text) ? q.text : undefined;
}

function futureNote(item: SpreadItem | undefined, day: string, format: (date: string) => string) {
  if (!item) return "";
  const later = item.days.filter(d => d.date > day && d.minutes > 0);
  const first = later[0], last = later.at(-1);
  const next = first ? "、次の仮置き " + format(first.date) : "";
  if (!item.horizonComplete) return next + "、締切までの予定は未取得";
  if (item.unplacedMinutes > 0) return next + "、未配置の分あり";
  return first && last && first !== last ? next + "、最後の仮置き " + format(last.date) : next;
}

function restingNote(rest: RestForecast | undefined, current: SpreadItem | undefined, noShortage: boolean) {
  if (!rest) return "";
  const placed = noShortage && current?.horizonComplete && current.unplacedMinutes === 0
    ? "、今の案は残り" + String(current.remainingMinutes) + "分を配置済み" : "";
  const risk = rest.shortageMinutes > 0
    ? "余裕を含めると" + String(rest.shortageMinutes) + "分不足する見込み" : "余裕を含めても収まる見込み";
  return placed + "、今日の作業をすべて休む場合の試算: 残り" + String(rest.remainingMinutes)
    + "分、明日の仮置き" + String(rest.tomorrowMinutes) + "分、" + risk;
}

function actionNote(task: PlanningTask, actionId: string | undefined, aiConsent: boolean) {
  const node = task.fm_task_nodes?.find(n => n.id === actionId);
  if (!node) return "";
  const progress = node.progress_percent ? `・本人の記録${String(node.progress_percent)}%` : "";
  if (!aiConsent || !node.prep_requested) return progress;
  const received = task.fm_task_preparations?.some(p => p.node_id === actionId);
  return progress + (received ? "・下準備が到着・作業は未完了" : "・下準備は依頼済み・未着");
}

export function buildCallVariables(input: CallContextInput, random = Math.random): CallVariables {
  const { plan, timeZone } = input;
  const text = callText(input);
  const now = Date.parse(input.now);
  const at = (iso: string | number) => clock(new Date(iso).toISOString(), timeZone);
  const monthDay = new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" });
  const deadline = (due: number) => monthDay.format(due) + (localMinuteOfDay(due, timeZone) === DATE_ONLY_MINUTE ? "" : " " + at(due));
  const risks = new Map((input.deadlineRisks ?? deadlineRisks(input.tasks, plan.decision, plan.spread ?? [], plan.date, now, timeZone))
    .map(risk => [risk.taskId, risk]));
  const overdue = new Set(plan.decision.outlooks.filter(row => row.outlook === "overdue").map(row => row.taskId));
  const declined = new Set(input.declined?.filter(item => Date.parse(item.until) > now).map(item => item.actionId));
  const open = input.tasks.filter(t => t.status === "open" && !t.completed_at).flatMap(task => {
    const actions = taskActions(task);
    const chosen = plan.decision.blocks.find(b => b.taskId === task.id)?.actionId;
    const action = actions.find(a => a.id === chosen) ?? actions[0];
    if (!action) return [];
    const pause = input.pausedTasks?.has(task.id) ? "今日はここまで" : declined.has(action.id) ? "今は見送り" : null;
    const title = text.canShare(task.title) ? task.title : "タスク";
    return [{ task, title, actions, action, pause, risk: risks.get(task.id) }];
  });
  const urgent = open.flatMap(({ task, title, risk }) => {
    if (!task.due_at || risk?.level !== "behind") return [];
    const { taskId, shortageMinutes } = risk;
    const dueAt = Date.parse(task.due_at);
    if (overdue.has(taskId)) return [{ taskId, dueAt, text: `${title}: ${deadline(dueAt)}の締切を過ぎている` }];
    if (!shortageMinutes || shortageMinutes <= 0) return [];
    return [{ taskId, dueAt, text: `${title}: ${deadline(dueAt)}の締切までに、今の案では遅れへの備えを含めると${String(shortageMinutes)}分不足する見込み` }];
  }).sort((a, b) => a.dueAt - b.dueAt || a.taskId.localeCompare(b.taskId, "en"));
  const unknown = open.some(({ task, risk }) => task.due_at && (!risk || risk.level === "unknown"));
  const question = callQuestion(plan, now);
  const questionText = question && spokenQuestion(question, input, text);
  const options = question && questionText ? question.options.filter(({ label, outcome }) => text.canShare(label) && text.canShare(outcome)) : [];
  const { next } = plan.decision;
  const block = !questionText && "block" in next && !declined.has(next.block.actionId) && !input.pausedTasks?.has(next.block.taskId)
    ? next.block : undefined;
  let nextAction = "なし";
  let proposed = "なし";
  if (block) {
    const minutes = String((block.end - block.start) / 60_000) + "分";
    const title = text.subject(block.title);
    const task = open.find(item => item.task.id === block.taskId);
    const slot = plan.blocks.find(b => b.stepId === block.actionId && b.start === block.start);
    const where = slot?.where && PLACE_KIND_LABEL[slot.where.kind];
    nextAction = `${at(block.start)}から${title}（${minutes}）`;
    proposed = `次は${at(block.start)} ${where ? where + "で " : ""}${task?.title ?? ""}${title}（${minutes}）`;
  } else if (next.kind === "rest") nextAction = at(next.until) + "まで休憩";
  else if (next.kind === "wind_down") nextAction = "寝る準備";
  const today = localDate(now, timeZone);
  const spread = new Map(plan.spread?.map(item => [item.taskId, item]));
  const formatDate = (date: string) => monthDay.format(planDayStart(date, timeZone));
  return {
    call_kind: input.kind,
    call_goal: (questionText ? "1つだけ確かめる。答えが一つに決まったら、承認後にどう変わるかを伝える。" : "頭の中を話す。本人の話を聞く。次の一歩は提案だけ。")
      + "分かっていることは聞き返さない。時刻を尋ねない。休むなら該当する不足か期限超過だけ一言添える。勝手に予定を変えない。"
      + "下準備の提案は今回の選択肢にある場合だけ。"
      + (input.calendarUnconfirmed ? "先の予定は未確認。明日の空きや間に合うかは分からない。" : "")
      + (input.ifResting?.size
        ? "全部休むなら、その作業の休む場合の試算を見通しより優先。仮置きは取れそうな時間。不足は遅れに備える余裕込みで、残りからの引き算は禁止。"
          + "予定どおりのときは休む場合の不足を使わない。今の案と足し合わせない。明日全体の試算を朝だけに転用しない。"
        : "") + "予定は時刻指定分のみ。終日予定は未確認。",
    opening_line: questionText ?? listeningLine(input.kind === "manual" ? random() : 0),
    question_text: questionText ?? "なし",
    question_options: JSON.stringify(options.map(({ label, outcome }) => ({ label, outcome }))),
    next_action: questionText ? "なし" : nextAction,
    user_name: "",
    now_local: clock(input.now, timeZone),
    today_local: localDay(input.now, timeZone),
    condition_note: conditionNote(plan) + (plan.capacity ? "" : timePreferenceNote(plan)),
    schedule: fixedSchedule(input),
    proposed_plan: proposed,
    deadline_risk: urgent.slice(0, MAX_DEADLINE_NOTES).map(item => item.text).join(" / ")
      || (unknown ? "締切までの見通しは未確認" : "なし"),
    open_tasks: open.length > 0
      ? open.map(({ task, title, actions, action, pause, risk }) => {
        const noTime = task.due_at && localMinuteOfDay(Date.parse(task.due_at), timeZone) === DATE_ONLY_MINUTE;
        const due = task.due_at ? `締切 ${deadline(Date.parse(task.due_at))}` + (noTime ? "、締切時刻は未確認" : "") : "締切なし";
        const current = spread.get(task.id);
        const forecast = futureNote(current, plan.date, formatDate)
          + restingNote(input.ifResting?.get(task.id), current, risk?.level === "on_track" || risk?.level === "tight");
        if (pause) return `${title}（${due}、${pause}${forecast}）`;
        const start = task.planned_at ? Date.parse(task.planned_at) : NaN;
        const agreed = Number.isFinite(start) && localDate(start, timeZone) >= today
          ? `${monthDay.format(start)} ${at(start)} から、` : "";
        const count = knownActionCount(task, actions) ? `残り${String(actions.length)}個` : "量は未確認";
        const note = actionNote(task, action.id, hasAIConsent(input.profile));
        const goal = task.goal && text.canShare(task.goal) ? `、ゴール: ${task.goal}` : "";
        const step = block?.actionId === action.id ? "次は" : "未完了の作業";
        return `${title}（${agreed}${due}、${count}、${step}${text.subject(action.title)}${note}${forecast}${goal}）`;
      }).join(" / ")
      : "登録されたタスクはない",
    categories: input.categories.filter(text.canShare).join("、") || "未設定",
    bedtime: at(plan.bedtimeAt),
    memory: text.memory,
    task_kinds: taskKindsForCall(),
    task_weights: taskWeightsText(input.taskWeights, false) || "まだない",
  };
}
