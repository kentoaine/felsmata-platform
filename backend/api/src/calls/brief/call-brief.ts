import { localMinuteOfDay, planDateFor, planDayStart, type EngineInput, type Outlook, type Placed } from "@felsmata/rhythm";
import type { CallKind } from "../../models";
import type { CallProjection } from "../../planning/day-plan";
import { clockTime, subject } from "../../planning/question-text";
import { placementHistory, type EarlierPlacement, type ShortCallKind } from "../brain/call-brain-context";
import { deadlineWindow, PLACE_KIND_LABEL } from "./phrases";
import { MINUTE } from "../../planning/day-projection";
import type { CallOffer } from "../call-offers";
import { eventName, offerFor, verifiedProjection, voiceOffer, type CallEvent } from "./offers";

export type CallPurpose = "intake" | "morning_plan" | "evening_review" | "open"
  | "start_support" | "before_event" | "after_event" | "deadline_risk";

export interface BriefStep { say: string; ask?: string }
export interface CallBrief {
  purpose: CallPurpose;
  opening: string;
  steps: BriefStep[];
  doneWhen: string;
  offers: CallOffer[];
  unknowns: string[];
  background: string[];
}

export interface BriefTask {
  id: string;
  ref: string;
  title: string;
  status: "open" | "inbox";
  project?: string;
  goal?: string;
  deliverable?: string;
  preparation?: string;
  dueAt?: string;
  noDeadlineConfirmed?: boolean;
  progressNote?: string;
  plannedAt?: string;
  paused?: boolean;
  started?: boolean;
  needsOutline?: boolean;
  actions: { id: string; title: string; parent?: string; doneWhen?: string; preparation?: string; progress?: number }[];
}

export interface BriefInput {
  kind: CallKind;
  supportsTaskDecisions: boolean;
  now: number;
  timeZone: string;
  tasks: BriefTask[];
  events: CallEvent[];
  places?: EngineInput["places"];
  background: string[];
  projection?: CallProjection;
  history?: EarlierPlacement[];
  short?: ShortCallKind;
  focus?: string;
  actionId?: string;
  inactive?: "resolved" | "unknown" | Placed;
  singleQuestion?: string;
}

function purposeOf({ kind, short }: BriefInput): CallPurpose {
  if (kind === "intake") return "intake";
  if (kind === "morning") return "morning_plan";
  if (kind === "evening") return "evening_review";
  if (kind === "manual") return "open";
  if (short === "at_risk") return "deadline_risk";
  if (short === "before_event") return "before_event";
  return kind === "nudge" ? "start_support" : "after_event";
}

const ending: Record<CallPurpose, string> = {
  intake: "候補を確かめ終えるか、本人が切り上げたら確認画面を案内する。",
  morning_plan: "今日やる作業と開始に同意したか、今日は決めないと言ったら終える。",
  evening_review: "残りの置き先に同意したか、今日は保留にしたら終える。今夜は作業を足さない。",
  open: "切り出した用件が片づいたら終える。本人が別の話を始めたらそちらを優先する。ほかの用件は尋ねない。",
  start_support: "着手済み、次の一歩、置き直し先のどれかを確かめたら終える。",
  before_event: "予定までに進めるか、見送るかが決まったら終える。",
  after_event: "次の一歩に同意するか、保留になったら終える。延長を聞いただけでは終えない。",
  deadline_risk: "締切に間に合わせるために調整する点が決まるか、保留になったら終える。",
};

const obstacle = "量が多い、どこからか分からん、いま時間がない、どれが近い？";
const afterDecline = "案を断られて理由が分からないときだけ、引っかかりを一つ";
const extra = "ほかに抱えとるもんは？";
const missingPlans = "カレンダーに載っとらん予定、ある？";
const closing = "決めたことは電話のあと、確認画面で見られるよ。";

function label(task: BriefTask) {
  return (task.project ? subject(task.project) + "の" : "") + subject(task.title);
}

function due(task: BriefTask, zone: string) {
  if (!task.dueAt) return;
  const at = Date.parse(task.dueAt);
  const date = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", timeZone: zone }).format(at);
  const minute = localMinuteOfDay(at, zone);
  return minute === 1439 ? date : date + clockTime(minute);
}

function unclear(task: BriefTask) {
  return !task.deliverable && !task.goal && !task.actions.some(action => action.doneWhen)
    && (!task.actions.length || (task.actions.length === 1 && task.actions[0]?.title === task.title));
}

function unknownDeadline(task: BriefTask) {
  return !task.dueAt && !task.noDeadlineConfirmed;
}

export function agreedStart(at: string | null | undefined, dayStart: number) {
  if (!at) return;
  const start = Date.parse(at);
  if (start >= dayStart) return start;
}

function ownership(task: BriefTask) {
  return label(task) + "は自分の用件で合うとる？";
}

function candidateQuestions(candidates: BriefTask[], unknowns: Set<string>) {
  for (const task of candidates) {
    unknowns.add(ownership(task));
    if (task.dueAt) unknowns.add(label(task) + "の締切が合っているか");
    if (unknownDeadline(task)) unknowns.add(label(task) + "の締切の有無と期限");
  }
  if (candidates.some(unclear)) unknowns.add("引き受けた候補で、本人の返事から一歩を決められないときだけ、取り組む範囲");
}

function riskStep(task: BriefTask, row: Outlook, now: number): BriefStep {
  const risk = row.outlook === "overdue" ? "締切を過ぎとるよ。"
    : deadlineWindow(row, now) ?? "余裕をみると締切までに" + String(row.shortageMinutes) + "分足りん見込みやよ。";
  return { say: subject(task.actions[0]?.title ?? task.title) + "は" + risk, ask: "先に仕上げる範囲を絞れそう？" };
}

function placeFor(offer: CallOffer, input: BriefInput) {
  const start = Date.parse(offer.startAt);
  const span = input.places?.find(p => p.start <= start && start + offer.minutes * MINUTE <= p.end);
  const label = span && PLACE_KIND_LABEL[span.kind];
  return label ? label + "で" : "";
}

function suggestion(offer: CallOffer, input: BriefInput, unknowns: Set<string>): BriefStep {
  if (!input.inactive) unknowns.add(afterDecline);
  const task = input.tasks.find(row => row.id === offer.taskId);
  const project = task?.project ? subject(task.project) + "の" : "";
  const where = placeFor(offer, input);
  const say = project + subject(offer.title) + "、" + offer.spoken + (where ? "なら" + where + "進められそうやよ。" : "なら空いとるよ。");
  return { say, ask: "この時間で始めよか？" };
}

function outlookStep(row: Outlook): BriefStep | undefined {
  if (row.outlook === "unknown") return { say: "締切まで収まるかは未確認。必要なら check_change で確かめる。" };
  if (row.outlook === "overdue") return { say: "締切を過ぎとるよ。", ask: "期限の相談はできそう？" };
  if (row.outlook === "short") return { say: "余裕をみると" + String(row.shortageMinutes) + "分足りん見込みやよ。", ask: "範囲を絞れそう？" };
}

function reviewSteps(input: BriefInput, plan: CallProjection | undefined, open: BriefTask[], offers: CallOffer[], unknowns: Set<string>): BriefStep[] {
  const { planned, done } = placementHistory(input.history, input.now);
  const unrecorded = open.filter(task => !task.progressNote && (!task.actions.length || task.actions.some(a => !a.progress)));
  const actions = new Map(unrecorded.flatMap(task => task.actions.map(a => [a.id, a] as const)));
  const progress: string[] = [];
  for (const id of planned) {
    const action = id && actions.get(id);
    if (!action || action.progress || done.has(id)) continue;
    const question = subject(action.title) + "はどこまで進んだ？";
    unknowns.add(question);
    progress.push(question);
  }
  const today = planned.size
    ? "今日の予定" + String(planned.size) + "件のうち、完了の記録は" + String(done.size) + "件やよ。"
    : "いま残っとる作業は" + String(open.length) + "件やよ。";
  const first = offers[0];
  const ask = progress[0] ?? (first ? "残りの置き先、いま決めとく？" : unrecorded.length ? "ほかに進んだ分、ある？" : undefined);
  const steps: BriefStep[] = [{ say: today, ask }];
  if (first) {
    const offered = suggestion(first, input, unknowns);
    const row = plan?.decision.outlooks.find(o => o.taskId === first.taskId);
    const dated = row && !open.find(task => task.id === first.taskId)?.noDeadlineConfirmed ? row : undefined;
    const concern = dated && outlookStep(dated);
    steps.push(dated && !concern ? { ...offered, say: offered.say + "この案なら締切までに収まる見込みやよ。" } : offered);
    if (concern) steps.push(concern);
  } else if (open.length) steps.push({ say: "明日以降の置き先はまだ決まっとらんよ。" });
  return [...steps, { say: closing }];
}

function collectOffers(input: BriefInput, plan: CallProjection | undefined, purpose: CallPurpose, open: BriefTask[]) {
  if (!plan || input.singleQuestion || purpose === "intake") return [];
  if (input.inactive) {
    if (typeof input.inactive === "string") return [];
    const moved = offerFor(input.inactive, plan.engine, "brief", "b1", input.events);
    return moved ? [moved] : [];
  }
  const { decision, engine } = plan;
  if (purpose !== "evening_review" && (decision.next.kind === "rest" || decision.next.kind === "wind_down")) return [];
  const blocks = purpose === "evening_review" ? plan.futureDecisions.flatMap(day => day.blocks) : decision.blocks;
  const before = purpose === "before_event" ? input.events.find(event => event.start > input.now) : undefined;
  const offers: CallOffer[] = [];
  for (const block of blocks) {
    if (input.focus && block.taskId !== input.focus) continue;
    if (input.actionId && block.actionId !== input.actionId) continue;
    if (purpose === "before_event" && (!before || block.end > before.start)) continue;
    if (offers.some(o => o.taskId === block.taskId)) continue;
    const task = open.find(t => t.id === block.taskId);
    if (!task || task.paused || task.started || task.actions[0]?.id !== block.actionId || block.part.index !== 1) continue;
    const offer = offerFor(block, engine, "brief", "b" + String(offers.length + 1), input.events);
    if (offer) offers.push(offer);
    if (offers.length === 8 || (offers.length && input.short)) break;
  }
  return offers;
}

export function buildCallBrief(input: BriefInput): CallBrief {
  const { tasks, now, timeZone, inactive } = input;
  const purpose = purposeOf(input);
  const plan = verifiedProjection(input.projection, purpose === "evening_review");
  const open = tasks.filter(task => task.status === "open");
  const inbox = tasks.filter(task => task.status === "inbox").sort((a, b) => (a.project ?? "").localeCompare(b.project ?? "", "ja"));
  const offers = collectOffers(input, plan, purpose, open);
  const unknowns = new Set<string>();
  const background = [...input.background];
  for (const task of [...inbox, ...open]) {
    const name = label(task);
    const deadline = due(task, timeZone);
    const action = task.actions[0];
    const details = [task.status === "inbox" ? "候補" : "未完了", deadline && "締切 " + deadline,
      task.noDeadlineConfirmed && "締切なし（本人確認済み）", task.goal,
      task.deliverable, action?.parent, action?.title, action?.doneWhen,
      action?.progress ? "記録" + String(action.progress) + "%" : task.progressNote && "初回の進み具合 " + task.progressNote,
      task.preparation, action?.preparation].filter(Boolean);
    background.push(task.ref + " " + name + "（" + details.join("、") + "）");
  }
  const active = open.filter(t => !t.paused && !t.started);
  const dayStart = planDayStart(planDateFor(new Date(now).toISOString(), timeZone), timeZone);
  const late = active.flatMap(task => {
    const start = agreedStart(task.plannedAt, dayStart);
    return start !== undefined && start < now ? [{ task, start }] : [];
  }).sort((a, b) => b.start - a.start)[0]?.task;
  const risk = plan?.decision.outlooks.find(o => (!input.focus || o.taskId === input.focus)
    && active.some(t => t.id === o.taskId) && (o.outlook === "overdue" || (o.outlook === "short" && o.shortageMinutes > 0)));
  const urgent = risk && active.find(t => t.id === risk.taskId);
  const shortage = urgent ? riskStep(urgent, risk, now) : undefined;
  const first = offers[0];
  const remaining = plan ? new Set(plan.decision.blocks.map(block => block.actionId)).size : open.length;
  const fallback: BriefStep = { say: "今日の案に残っとる作業は" + String(remaining) + "件やよ。", ask: "足すもんある？" };
  const support = (task: BriefTask): BriefStep[] => {
    const title = task.actions.find(a => a.id === input.actionId)?.title ?? task.actions[0]?.title ?? task.title;
    const start = agreedStart(task.plannedAt, dayStart);
    const say = start !== undefined && start <= now
      ? subject(title) + "は" + clockTime(localMinuteOfDay(start, timeZone)) + "からの予定やったね。"
      : subject(title) + "の番やよ。";
    return [
      { say, ask: "もう始めとる？" },
      { say: "まだなら、引っかかりを一度だけ確かめる。", ask: obstacle },
      { say: "小さい一歩か別の枠を find_times で確かめて一案だけ伝える。", ask: "これでいけそう？" },
    ];
  };
  function stepsForCall(): BriefStep[] {
    if (input.singleQuestion) return [{ say: "", ask: input.singleQuestion }];
    if (inactive) {
      if (first) return [suggestion(first, input, unknowns)];
      const say = inactive === "resolved" ? "この1件はもう確認せんでええよ。" : "いま新しく確認する用件は0件やよ。";
      return [{ say }];
    }
    if (purpose === "open" && late) return support(late);
    if (purpose === "open" && shortage) return [shortage];
    if (purpose === "open" || purpose === "morning_plan") {
      for (const task of active) if (unknownDeadline(task)) unknowns.add(label(task) + "の締切の有無と期限");
    }
    switch (purpose) {
      case "intake": {
        candidateQuestions(inbox, unknowns);
        const projects = new Set(inbox.flatMap(t => t.project ?? []));
        const first = inbox[0];
        return [
          { say: (projects.size ? String(projects.size) + "件のプロジェクトから、" : "") + "候補が" + String(inbox.length) + "件あるよ。",
            ask: first ? ownership(first) : extra },
          ...(first ? [{ say: "同じプロジェクトから一件ずつ、本人の用件か、未確認の締切を順に確かめる。返事で分かったことは飛ばす。" },
            { say: "候補はここまでやよ。", ask: extra }] : []),
          { say: closing },
        ];
      }
      case "morning_plan": {
        if (!open.length && !inbox.length) return [fallback];
        candidateQuestions(inbox, unknowns);
        const nearest = open.filter(t => t.dueAt).sort((a, b) => Date.parse(a.dueAt ?? "") - Date.parse(b.dueAt ?? ""))[0];
        const count = inbox.length ? "未確認の候補が" + String(inbox.length) + "件あるよ。" : "抱えとる作業は" + String(open.length) + "件やよ。";
        const next = nearest ? "一番近い締切は" + label(nearest) + "の" + (due(nearest, timeZone) ?? "") + "やよ。" : "";
        const steps = [{ say: count, ask: missingPlans }];
        if (inbox.length) steps.push({ say: "抱えとる作業は" + String(open.length) + "件やよ。", ask: "候補も先に確かめる？" });
        return [...steps, ...(next ? [{ say: next }] : []), first ? suggestion(first, input, unknowns) : { say: "今日の開始はまだ決めず、足りない条件を確かめる。" }];
      }
      case "evening_review": return reviewSteps(input, plan, open, offers, unknowns);
      case "open": {
        if (inbox[0]) {
          candidateQuestions([inbox[0]], unknowns);
          return [{ say: "未確認の候補が" + String(inbox.length) + "件あるよ。", ask: ownership(inbox[0]) }];
        }
        const unscheduled = offers.find(o => active.some(t => t.id === o.taskId && agreedStart(t.plannedAt, dayStart) === undefined));
        if (unscheduled) return [suggestion(unscheduled, input, unknowns)];
        const vague = input.supportsTaskDecisions && active.find(unclear);
        if (vague) {
          unknowns.add(label(vague) + "の終わりの形");
          unknowns.add(afterDecline);
          return [
            { say: label(vague) + "は終わりの形がまだ決まっとらんね。", ask: "何ができたら一区切りにする？" },
            { say: (unknownDeadline(vague) ? "締切があるかを確かめ、" : "") + "find_times で小さい一歩を一案だけ出す。", ask: "この一歩から始めよか？" },
          ];
        }
        const undated = active.find(unknownDeadline);
        if (undated) return [{ say: label(undated) + "は締切が空欄やよ。", ask: "期限はある？" }];
        return [fallback];
      }
      case "start_support": {
        const task = input.focus ? active.find(t => t.id === input.focus) : late ?? active.find(t => t.id === first?.taskId);
        if (!task) return [fallback];
        return support(task);
      }
      case "before_event": {
        const event = input.events.find(e => e.start > now);
        if (!event) return [fallback];
        const name = eventName(event, timeZone);
        if (!first) return [{ say: name + "までに追加する作業はないよ。" }];
        if (first.spoken.includes(name)) return [suggestion(first, input, unknowns)];
        unknowns.add(afterDecline);
        return [{ say: "このあと" + name + "があるよ。", ask: "その前に" + placeFor(first, input) + subject(first.title) + "を" + first.spoken + "進めよか？" }];
      }
      case "after_event": {
        const event = input.events.filter(e => e.end <= now).sort((a, b) => b.end - a.end)[0];
        const say = event ? (event.title ? event.title + "は" : "ひとつ前の予定は") + clockTime(localMinuteOfDay(event.end, timeZone)) + "までやったね。"
          : "いま" + clockTime(localMinuteOfDay(now, timeZone)) + "やよ。";
        if (!active.length) return [{ say }];
        return [{ say, ask: event ? "まだ延びとる？" : "このあと予定の変更ある？" }, ...(first ? [suggestion(first, input, unknowns)] : [])];
      }
      case "deadline_risk": return [shortage ?? fallback];
    }
  }
  const steps = stepsForCall();
  const firstStep = steps[0] ?? fallback;
  for (const step of steps) if (step.ask) unknowns.add(step.ask);
  return {
    purpose, opening: firstStep.say + (firstStep.ask ?? ""), steps, offers, unknowns: [...unknowns], background,
    doneWhen: !unknowns.size ? "確認することはない。問いを足さず終える。"
      : input.singleQuestion ? "この一問の答えを承認待ちにして終える。"
      : inactive ? "新しく促さない。置き直す案を伝えたら本人の返事を待って終える。" : ending[purpose],
  };
}

export function serializeBrief(brief: CallBrief, tasks: BriefTask[]) {
  const offers = brief.offers.map(offer => voiceOffer(offer, tasks.find(task => task.id === offer.taskId)?.ref));
  return JSON.stringify({ ...brief, offers });
}
