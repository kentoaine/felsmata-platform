import type { PlanningTask } from "../../models";
import { titleKey } from "../../tasks/task-actions";
import type { Decision } from "./candidate-decisions";
import { itemDetail, itemKey, type ReviewRow } from "./items";
import type { SpokenStart } from "./spoken-starts";
import type { Outline } from "./spoken-works";

type CallReviewRow = ReviewRow & { call_id: string };

function plansOf(rows: readonly CallReviewRow[], taskId: string) {
  return rows.filter(row => row.item_group === "plan" && row.detail.taskId === taskId
    && !row.detail.actionProgress && !row.detail.dayAnswer && !row.detail.questionAnswer);
}

/** 合意した開始を、同じ作業の項目があれば中に入れ、無ければ 1 件足す。迷った開始は、最初から入る締切と混ぜず別の 1 件にする。 */
export function addSpokenStarts(rows: CallReviewRow[], starts: readonly SpokenStart[], { callId, open, confirmedKeys }: {
  callId: string; open: readonly PlanningTask[]; confirmedKeys: ReadonlySet<string>;
}) {
  for (const { offer: { title, startAt }, taskId, verdict } of starts) {
    const agreed = verdict === "agreed";
    const task = open.find(one => one.id === taskId);
    if (!task) {
      const added = rows.filter(row => row.item_group === "task" && titleKey(row.title) === titleKey(title));
      if (agreed && !taskId && added.length === 1 && added[0]) added[0].detail.startAt = startAt;
      continue;
    }
    if (confirmedKeys.has(itemKey("plan", task.title))) continue;
    const plans = plansOf(rows, task.id);
    // 通話の頭脳が確かめた案は、案そのものの識別子と版を持つ。
    if (plans.some(row => row.detail.candidateId)) continue;
    const [plan] = plans;
    if (task.planned_at && Date.parse(task.planned_at) === Date.parse(startAt)) {
      if (!agreed || !plan?.detail.startAt) continue;
      plan.detail.startAt = null;
      if (!plan.detail.dueAt && !plan.detail.invalidDue && !plan.detail.actionCount) rows.splice(rows.indexOf(plan), 1);
      continue;
    }
    if (agreed && plan) {
      plan.detail.startAt = startAt;
      continue;
    }
    if (plan?.detail.startAt) continue;
    rows.push({ call_id: callId, item_group: "plan", title: task.title, detail: itemDetail.parse({
      taskId: task.id, taskTitle: task.title, startAt, summaryFromApproval: true, ...(agreed ? {} : { needsConfirmation: true }),
    }) });
  }
}

/** 1 つの作業について、裏の取れた手順とプロジェクト。sure は、手順のすべてに本人のはっきりした言葉があること。 */
export interface WorkDetail { outline?: Outline; sure: boolean; project?: string }

export function addNoDeadlines(rows: CallReviewRow[], tasks: readonly PlanningTask[], { callId, noDeadline, confirmedKeys }: {
  callId: string; noDeadline: ReadonlySet<string>; confirmedKeys: ReadonlySet<string>;
}) {
  for (const key of noDeadline) {
    const task = tasks.find(t => t.id === key);
    if (task && confirmedKeys.has(itemKey("plan", task.title))) continue;
    let row = task ? plansOf(rows, task.id).find(plan => !plan.detail.needsConfirmation && !plan.detail.candidateId)
      : rows.find(item => item.item_group === "task" && titleKey(item.title) === key);
    if (!row && task?.status === "open") {
      row = { call_id: callId, item_group: "plan", title: task.title, detail: itemDetail.parse({ taskId: task.id, taskTitle: task.title }) };
      rows.push(row);
    }
    if (!row || row.detail.intake === "drop") continue;
    row.detail.noDeadline = { previousDueAt: task?.due_at ?? null };
    row.detail.dueAt = null;
    delete row.detail.invalidDue;
    row.detail.summaryFromApproval = true;
  }
}

/** 話に出た候補の採否を 1 件ずつ足す。引き受けた候補には、通話で決まった締切・開始・手順・プロジェクトを一緒に入れる。 */
export function addCandidates(rows: CallReviewRow[], candidates: readonly PlanningTask[], { callId, confirmedKeys, decisions, starts, requested, dueOf, workOf }: {
  callId: string; confirmedKeys: ReadonlySet<string>;
  decisions: ReadonlyMap<string, Decision>; starts: readonly SpokenStart[];
  /** 本人が頼んだと読み取りだけが言っている候補。はっきりした返事が無ければ、最初は切で出す。 */
  requested?: ReadonlySet<string>;
  dueOf: (task: PlanningTask) => string | null;
  workOf?: (task: PlanningTask) => WorkDetail | undefined;
}) {
  for (const task of candidates) {
    if (confirmedKeys.has(itemKey("plan", task.title))) continue;
    const startAt = starts.find(start => start.taskId === task.id && start.verdict === "agreed")?.offer.startAt;
    const dueAt = dueOf(task);
    const said = decisions.get(task.id) ?? (startAt || dueAt ? "adopt" : undefined);
    if (!said && !requested?.has(task.id)) continue;
    const base = { taskId: task.id, taskTitle: task.title, summaryFromApproval: true };
    const work = workOf?.(task);
    rows.push({ call_id: callId, item_group: "plan", title: task.title, detail: itemDetail.parse(said === "drop" ? { ...base, intake: "drop" } : {
      ...base, intake: "adopt", startAt, dueAt, project: work?.project, ...(work?.sure ? { outline: work.outline } : {}),
      ...(said ? {} : { needsConfirmation: true }),
    }) });
  }
}

/** 既存の作業について話した手順を、その作業への案として足す。新しい用件には、手順とプロジェクトをその用件の中に入れる。 */
export function addWorkDetails(rows: CallReviewRow[], open: readonly PlanningTask[], { callId, workOf }: {
  callId: string; workOf: (task: { id?: string; title: string }) => WorkDetail | undefined;
}) {
  for (const row of rows) {
    const work = row.item_group === "task" ? workOf(row) : undefined;
    if (work?.project) row.detail.project = work.project;
    if (work?.outline && work.sure) row.detail.outline = work.outline;
  }
  for (const task of open) {
    const work = workOf(task);
    if (!work?.outline) continue;
    rows.push({ call_id: callId, item_group: "plan", title: task.title, detail: itemDetail.parse({
      taskId: task.id, taskTitle: task.title, outline: work.outline, ...(work.sure ? {} : { needsConfirmation: true }),
    }) });
  }
}
