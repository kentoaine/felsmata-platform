import type { PlanningTask } from "../../models";
import { titleKey } from "../../tasks/task-actions";
import { itemDetail, itemKey, type ReviewRow } from "./items";
import type { SpokenStart } from "./spoken-starts";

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
