import { addDays, planDayStart, type Placed } from "@felsmata/rhythm";
import { z } from "zod";
import { beforeSleep, when, type CallTarget, type CheckedPlan } from "./call-brain-plan";
import { deadlineWindow } from "../brief/phrases";
import { verifiedProjection } from "../brief/offers";
import { spokenTitle } from "./call-brain-speech";
import type { Subject } from "../scheduling/call-rules";
import type { CallProjection } from "../../planning/day-plan";
import type { Db } from "../../db";
import { withinDeadline } from "../../http";
import type { CallKind } from "../../models";

export const shortCallKind = z.enum(["before_event", "action", "at_risk"] satisfies Subject["type"][]);
export type ShortCallKind = z.infer<typeof shortCallKind>;

export function shortKind(kind: CallKind, subject?: ShortCallKind): ShortCallKind | undefined {
  if (kind === "nudge") return "action";
  if (kind === "checkin" && subject !== "action") return subject;
}

export async function requestedTarget(db: Db, short: ShortCallKind | undefined, ids: { actionId?: string; taskId?: string },
  date: string, timeZone: string): Promise<CallTarget | undefined> {
  if (short === "at_risk" && ids.taskId) return { taskId: ids.taskId };
  if (short !== "action" || !ids.actionId) return;
  const { actionId } = ids;
  const started = await startedActions(db, date, timeZone);
  return { actionId, started: started?.has(actionId) };
}

export async function startedActions(db: Db, date: string, timeZone: string) {
  const from = new Date(planDayStart(date, timeZone)).toISOString();
  const until = new Date(planDayStart(addDays(date, 1), timeZone)).toISOString();
  const starts = await withinDeadline(700, signal => db.selectAll("fm_focus_sessions",
    `select=node_id,step_id&started_at=gte.${from}&started_at=lt.${until}&order=started_at.desc,id.asc`,
    z.object({ node_id: z.uuid().nullable(), step_id: z.uuid().nullable() }), signal));
  return starts && new Set(starts.flatMap(row => row.node_id ?? row.step_id ?? []));
}

const placement = z.object({
  task_id: z.uuid(), step_id: z.uuid().nullable(), outcome: z.enum(["pending", "done", "missed", "dropped"]),
  done_at: z.iso.datetime({ offset: true }).nullable(),
  step: z.object({ title: z.string() }).nullish(),
});
export type EarlierPlacement = z.infer<typeof placement>;

export function earlierPlacements(db: Db, date: string) {
  return withinDeadline(700, signal => db.selectAll("fm_placements",
    `select=task_id,step_id,outcome,done_at,step:fm_task_steps(title)&plan_date=eq.${date}&order=first_placed_at.asc,id.asc`, placement, signal));
}

export interface SummaryInput {
  kind: CallKind;
  shortCallKind?: ShortCallKind;
  events: readonly { start: string; noTaskOnly?: boolean }[];
  projection?: CallProjection;
  history?: EarlierPlacement[];
  plan?: CheckedPlan;
  inactive?: "resolved" | "unknown" | Placed;
}

function sequence(blocks: readonly Placed[]) {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const block of blocks) {
    if (seen.has(block.actionId)) continue;
    seen.add(block.actionId);
    titles.push(spokenTitle(block.title));
    if (titles.length === 3) break;
  }
  return titles.join("、");
}

export function placementHistory(history: EarlierPlacement[] | undefined, now: number) {
  const known = history?.filter(row => row.step_id && row.outcome !== "dropped") ?? [];
  const planned = new Set(known.map(row => row.step_id));
  const completed = known.filter(row => row.outcome === "done" && row.done_at && Date.parse(row.done_at) <= now);
  const done = new Set(completed.map(row => row.step_id));
  return { known, planned, completed, done };
}

function evening({ engine, futureDecisions }: CallProjection, history?: EarlierPlacement[]) {
  const { known, planned, completed, done } = placementHistory(history, engine.now);
  const example = known.find(row => row.step)?.step?.title;
  const finished = completed.find(row => row.step)?.step?.title;
  const previous = planned.size ? `今日は${example ? spokenTitle(example) + "を含む" : ""}${String(planned.size)}件の予定で、`
    + `完了の記録は${finished && finished !== example ? spokenTitle(finished) + "を含む" : ""}${String(done.size)}件`
    : "今日の予定と完了の記録は未確認";
  const outstanding = engine.tasks.flatMap(t => t.actions);
  const remaining = outstanding.length ? `残りは全部で${String(outstanding.length)}件` : "残りの作業はないよ";
  const next = engine.calendarChecked && sequence(futureDecisions.flatMap(d => d.blocks));
  const after = beforeSleep(engine) ? "起きてから" : "明日以降";
  const order = next ? `${after}は${next}の順で進める案やよ。`
    : outstanding.length ? after + "の順番はまだ決まってないよ。" : "";
  return `${previous}。${remaining}。${order}`;
}

export function beforeEvent(events: SummaryInput["events"], projection: CallProjection) {
  const { now } = projection.engine;
  const start = Math.min(...events.filter(event => !event.noTaskOnly).map(event => Date.parse(event.start)).filter(at => at > now));
  if (!Number.isFinite(start)) return;
  const { next } = projection.decision;
  const item = "block" in next && next.block.start >= now && next.block.end <= start ? next.block : undefined;
  return { start, item };
}

export function summarizeCall({ kind, shortCallKind, events, projection, history, plan, inactive }: SummaryInput) {
  if (inactive === "resolved") return "この件はもう確認せんでええよ。";
  if (inactive === "unknown") return "この件の次の枠はまだ確認できてないよ。";
  const checked = verifiedProjection(projection, kind === "evening");
  if (inactive && checked) return checked.engine.calendarChecked
    ? `${spokenTitle(inactive.title)}の次の案は${when(inactive.start, checked.engine)}やよ。` : "先の予定は未確認やよ。";
  const decision = checked?.decision;
  const target = plan?.target;
  const next = target && "actionId" in target ? decision?.blocks.find(block => block.actionId === target.actionId)
    : decision && "block" in decision.next ? decision.next.block : undefined;
  if (shortCallKind === "before_event") {
    const event = checked && beforeEvent(events, checked);
    if (!checked || !event) return "このあとの予定は未確認やよ。";
    const item = event.item ? `それまでにできるのは${spokenTitle(event.item.title)}やよ。`
      : "それまでに追加する作業はないよ。";
    return `このあと${when(event.start, checked.engine).replace(/^今日/u, "")}から予定があるよ。${item}`;
  }
  if (!checked || !decision) return "今の計画はまだ確かめられてないよ。";
  if (shortCallKind === "at_risk") {
    const risk = decision.outlooks.find(row => (!target || row.taskId === plan.focus)
      && (row.outlook === "short" || row.outlook === "overdue"));
    if (risk) {
      const task = checked.engine.tasks.find(t => t.id === risk.taskId);
      const title = spokenTitle(task?.actions[0]?.title ?? "");
      const nextStep = plan?.candidates.find(c => c.taskId === risk.taskId)?.speech ?? "どこを調整できるか、確かめたいんよ。";
      if (risk.outlook === "overdue") return `${title}の締切を過ぎとるよ。${nextStep}`;
      const timing = deadlineWindow(risk, checked.engine.now);
      if (timing) return title + "は" + timing + nextStep;
      if (risk.shortageMinutes > 0) return `${title}は締切までに${String(risk.shortageMinutes)}分足りない見込みやよ。${nextStep}`;
    }
    return "締切までの進め方を確かめたいんよ。";
  }
  if (kind === "evening") return evening(checked, history);
  if (next) {
    const title = spokenTitle(next.title);
    if (target && next.start > checked.engine.now) return `${title}、${when(next.start, checked.engine)}から始められそう？`;
    return shortCallKind === "action" ? `${title}、今から始められそう？` : `次は${title}やよ。`;
  }
  return "いま始める作業はないよ。";
}
