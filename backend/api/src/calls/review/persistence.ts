import { STEP_MINUTES, localIso, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import { z } from "zod";
import { storedPrompt } from "../call-day-answer";
import type { Db } from "../../db";
import type { Env } from "../../env";
import { HttpError } from "../../http";
import { normalizedId, callItemRow, callRow, type CallItemRow, type CallRow } from "../../models";
import { listTasks, listTaskTrees } from "../../tasks/task-data";
import { decomposeTaskTree } from "../../tasks/task-decomposition";
import { logUpstreamStatus } from "../../upstream-log";
import { syncTaskContact } from "../scheduling/task-contact";
import { type ReviewRow, deviceReviewItem, itemDetail } from "./items";
import { outlineAssumptions } from "./spoken-works";

const SHORT_MEMORY_MS = 7 * 86_400_000;

export async function summarizeApprovedTasks(db: Db, callId: string, timeZone: string) {
  const approved = await db.select("fm_call_items", `select=item_group,detail&call_id=eq.${callId}&accepted=is.true&order=id.asc`,
    callItemRow.pick({ item_group: true, detail: true }));
  const tasks = approved.flatMap((item) => {
    if (item.item_group === "memory" || item.detail.summaryFromApproval !== true) return [];
    const { taskId, kind, startAt, dueAt, restMinutes, intake } = itemDetail.parse(item.detail);
    const at = startAt ?? dueAt;
    if (restMinutes || (item.item_group === "plan" && (!taskId || (!at && intake !== "adopt")))) return [];
    const label = kind ? taskKindSpec(kind).label : "タスク";
    if (!at) return [{ at: Number.MAX_SAFE_INTEGER, text: `${label}を追加` }];
    const date = Date.parse(at);
    const stamp = localIso(date, timeZone).slice(5, 16).replace("-", "/").replace("T", " ");
    return [{ at: date, text: `${label}は${stamp}${startAt ? "開始" : "締切"}` }];
  }).sort((a, b) => a.at - b.at);
  if (tasks.length === 0) return;
  const parts = tasks.slice(0, 3).map((task) => task.text);
  if (tasks.length > 3) parts.push(`ほか${String(tasks.length - 3)}件`);
  await db.update("fm_calls", `id=eq.${callId}`, { summary: parts.join("。") + "。" }, callRow);
}

export async function saveReview(db: Db, started: CallRow, conversationId: string | undefined | null,
  review: (ReviewRow & { call_id: string })[], supportsDecisions: boolean, end?: { summary: string; missed_call?: null; day_question?: z.infer<typeof storedPrompt> | null }) {
  await db.remove("fm_call_items", `call_id=eq.${started.id}&accepted=is.null`);
  const items = review.length > 0 ? await db.insert("fm_call_items", review, deviceReviewItem(supportsDecisions)) : [];
  if (!end) return { call: started, items };
  const [call] = await db.update("fm_calls", `id=eq.${started.id}`, {
    ...(conversationId ? { conversation_id: conversationId } : {}),
    ended_at: new Date().toISOString(), ...end,
  }, callRow);
  if (!call) throw new HttpError(404, "call_not_found");
  return { call, items };
}

export function applyChanges(items: CallItemRow[], now: number) {
  const tasks: {
    item_id: string; id: string; title: string; category: string | null; due_at: string | null; planned_at: string | null; goal: string;
    kind: TaskKind | null; quantity: number | null;
  }[] = [];
  const steps: { task_id: string; title: string; minutes: number; position: number }[] = [];
  const plans: { item_id: string; task_id: string | null; task_title: string | null; due_at: string | null; planned_at: string | null }[] = [];
  const memories: { item_id: string; kind: "short" | "long"; body: string; expires_at: string | null; category: string | null }[] = [];
  const weights: { item_id: string; kind: string; phase_key: string; multiplier: number; skip: boolean }[] = [];
  const adopted: string[] = [];
  const dropped: string[] = [];
  const assumptions = new Map<string, string[]>();
  for (const item of items) {
    const detail = itemDetail.parse(item.detail);
    if (detail.invalidDue && item.item_group !== "memory") throw new HttpError(409, "call_items_changed");
    if (item.item_group === "memory" && (detail.callRule || detail.memoryChange)) continue;
    const category = (detail.category ?? "").trim().slice(0, 24) || null;
    // 承認のトリガーが、項目と同じ ID の行に project を書く。
    const target = item.item_group === "task" ? item.id : detail.taskId;
    if (detail.outline && target && detail.intake !== "drop") assumptions.set(target, outlineAssumptions(detail.outline));
    if (item.item_group === "task") {
      const taskId = item.id;
      const title = item.title.slice(0, 120);
      tasks.push({
        item_id: item.id, id: taskId, title, category, due_at: detail.dueAt, planned_at: detail.startAt, goal: (detail.goal ?? "").slice(0, 200),
        kind: detail.kind, quantity: detail.kind === null ? null : detail.quantity,
      });
      steps.push({ task_id: taskId, title, minutes: STEP_MINUTES, position: 0 });
    } else if (item.item_group === "memory" && detail.weight) {
      weights.push({
        item_id: item.id, kind: detail.weight.kind, phase_key: detail.weight.phaseKey, multiplier: detail.weight.multiplier, skip: detail.weight.skip,
      });
    } else if (item.item_group === "plan" && detail.intake) {
      if (!detail.taskId) throw new HttpError(409, "call_items_changed");
      (detail.intake === "adopt" ? adopted : dropped).push(detail.taskId);
    } else if (item.item_group === "plan") {
      if (detail.dueAt && !detail.taskId && !detail.taskTitle) throw new HttpError(409, "call_items_changed");
      if ((detail.taskId ?? detail.taskTitle) && (detail.dueAt ?? detail.startAt)) {
        plans.push({ item_id: item.id, task_id: detail.taskId, task_title: detail.taskTitle, due_at: detail.dueAt, planned_at: detail.startAt });
      }
    } else {
      memories.push({
        item_id: item.id,
        kind: detail.lasting ? "long" : "short",
        body: item.title.slice(0, 400),
        expires_at: detail.lasting ? null : new Date(now + SHORT_MEMORY_MS).toISOString(),
        category,
      });
    }
  }
  const created = [...tasks.map(task => task.id), ...adopted];
  const changed = [...new Set([...created, ...assumptions.keys(), ...plans.flatMap(plan => plan.task_id ?? [])])];
  return { created, adopted, dropped, changed, assumptions, args: { p_tasks: tasks, p_steps: steps, p_plans: plans, p_memories: memories, p_weights: weights } };
}

/** 作ったタスクと引き受けた候補を行動に分け、通話で手順を話したタスクは、その話を前提にして分け直す。 */
export async function planTasks(db: Db, env: Env, { created, assumptions }: { created: string[]; assumptions: ReadonlyMap<string, string[]> },
  answered: ReadonlySet<string>) {
  let failed = [...new Set([...created, ...assumptions.keys()])];
  let decomposed = 0;
  if (failed.length === 0) return { decomposed, failed };
  try {
    const current = await listTaskTrees(db, `id=in.(${failed.join(",")})`);
    const results = await Promise.allSettled(current.map(task => {
      const spoken = assumptions.get(task.id);
      return decomposeTaskTree(db, env, task, { ...(spoken ? { assumptions: spoken } : {}), ...(answered.has(task.id) ? { answered: true } : {}) });
    }));
    failed = current.filter((_, index) => {
      const result = results[index];
      return result?.status !== "fulfilled" || !result.value;
    }).map(task => task.id);
    decomposed = current.length - failed.length;
  } catch {
    logUpstreamStatus("PostgREST", "decompose_context", 0);
  }
  if (failed.length > 0) {
    try {
      const marked = await db.select("fm_tasks", `select=id&id=in.(${failed.join(",")})&decompose_failed=eq.true`, normalizedId);
      failed = marked.map((task) => task.id);
    } catch {
      logUpstreamStatus("PostgREST", "decompose_failed_read", 0);
    }
  }
  return { decomposed, failed };
}

/** 反映で動いた開始を、開始の確認の予定に渡す。見送った候補しか無いときは、届いた候補の通知だけを片づける。 */
export async function syncChangedContacts(db: Db, env: Env, userId: string, { changed, dropped }: { changed: string[]; dropped: string[] }) {
  const tasks = changed.length ? await listTasks(db, `id=in.(${changed.join(",")})`) : [];
  const agreed = tasks.filter(task => task.planned_at);
  for (const task of agreed.length ? agreed : tasks.slice(0, 1)) await syncTaskContact(db, env, userId, { changed: task });
  if (!tasks.length && dropped[0]) await syncTaskContact(db, env, userId, { changed: dropped[0] });
}
