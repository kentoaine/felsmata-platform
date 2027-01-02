import { TASK_KINDS, taskKindSpec } from "@felsmata/rhythm";
import { z } from "zod";
import { normalizeDateTime } from "../../ai/extracted-time";
import { answerRecord } from "../../planning/answer-record";
import { actionProgress } from "../call-progress";
import { questionAnswer } from "../call-questions";
import { callRule, lastRuleOnly, ruleTitle } from "../call-rule-proposal";
import { callWeight, lastWeightOnly, reflectWeight, type CurrentWeight } from "../call-weight";
import { memoryChange } from "../../memory/life-context";
import { memoryInfo } from "../../memory/memory-call";
import { callItemRow, type CallItemRow, type PlanningTask } from "../../models";
import { missedRule } from "../scheduling/ring-history";
import { titleKey } from "../../tasks/task-actions";
import { hasCountUnit } from "../../tasks/task-kind-text";
import { inRangeQuantity } from "../../tasks/task-plan";
import { type NotedItem, restMinutes, type Extracted } from "./extraction";
import { outline, projectName } from "./spoken-works";

export function itemKey(group: CallItemRow["item_group"], title: string): string {
  return `${group}:${titleKey(title)}`;
}

export type ReviewRow = { item_group: CallItemRow["item_group"]; title: string; detail: z.infer<typeof itemDetail> };

/** 「締切は無い」と答えた行を端末に渡す形にする。採否を知る版には印で、知らない版には題名で伝える。 */
export function deviceReviewItem(supportsDecisions: boolean) {
  return callItemRow.transform(item => {
    const { noDeadline, ...detail } = item.detail;
    if (!noDeadline) return item;
    return supportsDecisions ? { ...item, detail: { ...detail, noDeadline: true } } : { ...item, title: item.title + "（締切なし）", detail };
  });
}

function rowOf(item: Extracted, timeZone: string, weights: readonly CurrentWeight[]): ReviewRow {
  const group = item.group === "task" && item.taskId ? "plan" : item.group;
  const kind = group === "task" ? item.kind : null;
  if (group === "memory" && item.callRule && !item.weight) {
    return { item_group: group, title: ruleTitle(item.callRule), detail: itemDetail.parse({ callRule: item.callRule }) };
  }
  const reflected = group === "memory" && item.weight ? reflectWeight(item.weight, weights) : null;
  return {
    item_group: group,
    title: (reflected?.title ?? item.title.trim()).slice(0, 200),
    detail: {
      minutes: null,
      actionCount: group === "memory" ? null : item.actionCount,
      kind,
      quantity: kind === null || !hasCountUnit(kind) ? null : inRangeQuantity(taskKindSpec(kind), item.quantity),
      weight: reflected?.weight ?? null,
      callRule: null,
      ...reviewTimes(item, timeZone),
      category: item.category,
      goal: item.goal,
      taskId: group === "plan" ? item.taskId : null,
      taskTitle: null,
      lasting: item.lasting,
    },
  };
}

export const itemDetail = z.object({
  candidateId: z.uuid().optional(),
  needsConfirmation: z.literal(true).optional(),
  taskChanged: z.literal(true).optional(),
  minutes: z.null().catch(null).default(null),
  actionCount: z.number().int().min(1).nullable().default(null),
  kind: z.enum(TASK_KINDS).nullable().catch(null).default(null),
  quantity: z.number().int().min(1).nullable().catch(null).default(null),
  weight: callWeight.nullable().catch(null).default(null),
  callRule: z.union([callRule, missedRule]).nullable().default(null),
  memoryChange: memoryChange.optional(),
  memoryInfo: memoryInfo.optional(),
  questionAnswer: questionAnswer.optional(),
  actionProgress: actionProgress.optional(),
  dayAnswer: answerRecord.optional(),
  restMinutes: restMinutes.optional(),
  /** 候補（inbox）の採否。adopt は未完了のタスクにし、drop は候補から外す。 */
  intake: z.enum(["adopt", "drop"]).optional(),
  outline: outline.optional(),
  project: projectName.optional(),
  summaryFromApproval: z.literal(true).optional(),
  noDeadline: z.object({ previousDueAt: z.string().nullable() }).optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().catch(null).default(null),
  invalidDue: z.boolean().optional(),
  startAt: z.iso.datetime({ offset: true }).nullable().catch(null).default(null),
  category: z.string().nullable().default(null),
  goal: z.string().nullable().default(null),
  taskId: z.uuid().nullable().catch(null).default(null),
  taskTitle: z.string().nullable().default(null),
  lasting: z.boolean().default(false),
});

export function isRestNote(item: NotedItem | undefined): boolean {
  if (!item) return false;
  return titleKey(item.title) === "休息" || (item.group === "memory" && item.title.includes("休息"));
}

/** 通話中のメモでも抽出結果でも、休息は確認用の応答にだけ載せる。 */
export function localRest(callId: string, item: Extracted | undefined, note: NotedItem | undefined, timeZone: string): CallItemRow | undefined {
  if ((item ?? note)?.group !== "plan" || item?.taskId) return;
  const start = normalizeDateTime(item?.startAt ?? note?.startAt ?? null, timeZone, "start");
  if (!start) return;
  const detail = itemDetail.parse({ startAt: new Date(start).toISOString(), restMinutes: item?.restMinutes ?? 20 });
  return { id: callId, call_id: callId, item_group: "plan", title: "休息", detail, accepted: null };
}

function reviewTimes(item: NotedItem, timeZone: string) {
  const dueAt = normalizeDateTime(item.dueAt, timeZone);
  const startAt = normalizeDateTime(item.startAt, timeZone, "start");
  return { dueAt, startAt, ...(!dueAt && item.dueAt?.trim() ? { invalidDue: true } : {}) };
}

function fillMissingTimes(detail: ReviewRow["detail"], other: ReturnType<typeof reviewTimes>) {
  detail.dueAt ??= other.dueAt;
  detail.startAt ??= other.startAt;
  if (detail.dueAt) delete detail.invalidDue;
  else if (other.invalidDue) detail.invalidDue = true;
}

/** メモ同士の訂正は後の指定を採る。新規タスクだけは締切が違えば別件として確認する。 */
function mergeNoteTimes(rows: ReviewRow[], times: ReturnType<typeof reviewTimes>, separateDeadlines: boolean) {
  const { dueAt, startAt } = times;
  const prior = separateDeadlines && dueAt
    ? rows.find(row => !row.detail.dueAt || Date.parse(row.detail.dueAt) === Date.parse(dueAt))
    : rows.at(-1);
  if (!prior) return false;
  if (dueAt) {
    prior.detail.dueAt = dueAt;
    delete prior.detail.invalidDue;
  } else if (!prior.detail.dueAt && times.invalidDue) prior.detail.invalidDue = true;
  if (startAt) prior.detail.startAt = startAt;
  return true;
}

function uniqueByTitle<T extends { title: string }>(tasks: readonly T[]) {
  const index = new Map<string, T | null>();
  for (const task of tasks) {
    const key = titleKey(task.title);
    index.set(key, index.has(key) ? null : task);
  }
  return index;
}

function linkTaskChanges<T extends ReviewRow>(rows: T[], open: readonly PlanningTask[], existing: Map<string, PlanningTask | null>): T[] {
  const byId = new Map(open.map(task => [task.id.toLowerCase(), task]));
  const added = uniqueByTitle(rows.filter(row => row.item_group === "task" && !existing.has(titleKey(row.title))));
  const changes = new Map<PlanningTask | T, T[]>();
  const merged = new Set<T>();
  for (const row of rows) {
    if (row.item_group === "memory") continue;
    const key = titleKey(row.title);
    if (row.item_group === "task") {
      if (!existing.has(key)) continue;
      row.item_group = "plan";
      row.detail.kind = null;
      row.detail.quantity = null;
      if (!row.detail.startAt && !row.detail.dueAt && !row.detail.invalidDue && !row.detail.actionCount
        && rows.some(other => other !== row && other.item_group === "plan" && titleKey(other.title) === key)) {
        merged.add(row);
        continue;
      }
    }
    const id = row.detail.taskId;
    row.detail.taskId = null;
    const target = id ? byId.get(id.toLowerCase()) : existing.has(key) ? existing.get(key) : added.get(key);
    if (!target || (id && titleKey(target.title) !== key && (existing.has(key) || added.has(key)))) continue;
    const parts = changes.get(target) ?? [];
    parts.push(row);
    changes.set(target, parts);
  }
  for (const [target, parts] of changes) {
    const change = "item_group" in target ? target : parts[0];
    if (!change) continue;
    const conflicts = (field: "startAt" | "dueAt") => new Set([change, ...parts].flatMap(row =>
      row.detail[field] ? [Date.parse(row.detail[field])] : [])).size > 1;
    if (conflicts("startAt") || conflicts("dueAt")) continue;
    if (!("item_group" in target)) {
      change.title = target.title;
      change.detail.taskId = target.id;
      change.detail.taskTitle = target.title;
    }
    for (const part of parts) {
      if (part === change) continue;
      fillMissingTimes(change.detail, part.detail);
      change.detail.actionCount ??= part.detail.actionCount;
      merged.add(part);
    }
  }
  return rows.filter(row => !merged.has(row));
}

interface ReviewSources {
  callId: string;
  timeZone: string;
  open: readonly PlanningTask[];
  weights: readonly CurrentWeight[];
  confirmedKeys: ReadonlySet<string>;
  noted: readonly NotedItem[];
  result: { items: readonly Extracted[]; summary?: string };
  proposals: readonly Extracted[];
  reserved: readonly { title: string }[];
  hideNote: (note: NotedItem) => boolean;
}

export function mergeReviewItems({
  callId, timeZone, open, weights, confirmedKeys, noted, result, proposals, reserved, hideNote,
}: ReviewSources) {
  const existing = uniqueByTitle(open);
  const candidates = lastRuleOnly(lastWeightOnly(proposals.map((item) => {
    const row = rowOf(item, timeZone, weights);
    const note = noted[item.notedIndex ?? -1];
    if (note && note.group !== "memory" && row.item_group !== "memory" && !hideNote(note)) {
      if (!row.detail.taskId && !existing.has(titleKey(row.title)) && existing.has(titleKey(note.title))) row.title = note.title;
      fillMissingTimes(row.detail, reviewTimes(note, timeZone));
    }
    return { call_id: callId, ...row };
  })))
    .filter((row) => row.title.length > 0 && !confirmedKeys.has(itemKey(row.item_group, row.title)));
  const rowKeys = new Set(candidates.map((row) => itemKey(row.item_group, row.title)));
  const coveredNotes = new Set(result.items.flatMap((item) => (item.notedIndex === null ? [] : [item.notedIndex])));
  // 番号を付けずに title だけ言い換えた同じ内容は見分けられず、メモと2行になって残る。
  const renamed = result.items.filter((item) => item.group === "memory" && (item.weight || item.callRule || item.placementRule));
  const ruleTitles = new Set([...renamed, ...candidates.filter(row => row.detail.callRule || row.detail.weight)]
    .map(item => titleKey(item.title)));
  const modelTitles = new Set([...candidates, ...renamed, ...reserved].map((item) => titleKey(item.title)));
  const unbound = candidates.filter(row => row.item_group === "plan" && !row.detail.taskId);
  const timeNotes: NotedItem[] = [];
  const noteRows = new Map<string, ReviewRow[]>();
  const repeatedTasks = new Map<string, ReviewRow[]>();
  for (const [index, item] of noted.entries()) {
    if (coveredNotes.has(index) || isRestNote(item) || hideNote(item)) continue;
    const title = titleKey(item.title);
    const newTask = item.group === "task" && !existing.has(title) && !rowKeys.has(itemKey("task", item.title))
      && unbound.some(row => titleKey(row.title) === title && (row.detail.startAt || row.detail.dueAt || row.detail.invalidDue || item.dueAt || item.startAt));
    if (modelTitles.has(title) && !newTask) {
      if (item.group !== "memory" && (item.dueAt || item.startAt)) timeNotes.push(item);
      continue;
    }
    if (item.group === "task" && existing.has(title) && "summary" in result && !item.startAt && !item.dueAt) continue;
    const group = item.group === "task" && existing.get(title) ? "plan" : item.group;
    const key = itemKey(group, item.title);
    if (group === "memory" && rowKeys.has(key)) continue;
    const rows = noteRows.get(key) ?? [];
    const times = group === "memory" ? null : reviewTimes(item, timeZone);
    const separate = group === "task" && !existing.has(title);
    if (times && mergeNoteTimes(rows, times, separate)) continue;
    const row = { call_id: callId, item_group: group, title: item.title, detail: itemDetail.parse(times ?? {}) };
    candidates.push(row);
    rows.push(row);
    noteRows.set(key, rows);
    if (separate && rows.length > 1) repeatedTasks.set(title, rows);
    rowKeys.add(key);
  }
  const linked = linkTaskChanges(candidates, open, existing);
  const linkedByTitle = uniqueByTitle(linked.filter(row => row.item_group !== "memory"));
  // 抽出済みの時刻は変えず、空欄だけを新しいメモから順に補う。
  for (const note of timeNotes.reverse()) {
    const key = titleKey(note.title);
    const match = linkedByTitle.get(key);
    const times = reviewTimes(note, timeZone);
    if (match && (!match.detail.taskId || existing.get(key) !== null)) {
      fillMissingTimes(match.detail, times);
    } else if (note.dueAt && linkedByTitle.has(key) && !linked.some(row => titleKey(row.title) === key && row.detail.dueAt)) {
      linked.push({ call_id: callId, item_group: "plan", title: note.title, detail: itemDetail.parse(times) });
    }
  }
  return { existing, linked, linkedByTitle, ruleTitles, repeatedTasks };
}
