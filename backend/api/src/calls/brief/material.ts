import { localDate, localIso, localMinuteOfDay } from "@felsmata/rhythm";
import { z } from "zod";
import { AI_CONSENT_VERSION, grantedAIVersion } from "../../ai/ai-consent";
import { canSendToSarashina } from "../../ai/sarashina";
import { PLACE_KIND_LABEL } from "./phrases";
import { canQuoteTask, clockTime } from "../../planning/question-text";
import { compact } from "../../planning/placement-rule";
import { taskActions } from "../../tasks/task-actions";
import type { CallTask } from "../../tasks/task-data";
import type { CallContextInput } from "../call-context";
import type { BriefInput, BriefTask } from "./call-brief";
import { eventName, type CallEvent } from "./offers";

export const personalFact = z.strictObject({
  topic: z.enum(["role", "project", "person", "blocker", "tool"]), text: z.string().trim().min(1).max(200),
});
export const eventTitle = z.strictObject({ start: z.iso.datetime({ offset: true }), title: z.string().trim().min(1).max(40) });

export interface CallMaterials {
  supportsTaskDecisions?: boolean;
  personalFacts?: z.infer<typeof personalFact>[];
  eventTitles?: z.infer<typeof eventTitle>[];
  subjects?: CallTask[];
  started?: ReadonlySet<string>;
}

const topics = { role: "役割", project: "プロジェクト", person: "関わる人", blocker: "止まりやすい所", tool: "道具" };

export function callPrivacyFilter({ profile, plan, places }: CallContextInput, allowTitles = false) {
  const key = (value: string) => compact(value).replace(/[\p{Cc}\p{Cf}]/gu, "").toLowerCase();
  const names = [profile.display_name, ...plan.events.flatMap(event => [allowTitles ? "" : event.title, event.place?.name ?? ""]),
    ...plan.blocks.map(block => block.where?.name ?? ""), ...places?.map(place => place.name ?? "") ?? []].map(key).filter(Boolean);
  return (text: string) => {
    const value = key(text);
    return !names.some(name => value.includes(name));
  };
}

export function safeForCall(input: CallContextInput, allowTitles = false) {
  const withoutNames = callPrivacyFilter(input, allowTitles);
  return (text: string) => withoutNames(text) && canSendToSarashina(text) && canQuoteTask(text);
}

function confirmedProgress(input: CallContextInput, safe: (text: string) => boolean, focus?: string) {
  const reply = input.progressAnswer;
  if (!reply || (focus && reply.taskId !== focus) || !safe(reply.title)) return;
  const name = Array.from(reply.title).slice(0, 24).join("");
  const day = localDate(Date.parse(reply.at), input.timeZone).split("-").slice(1).map(Number).join("/");
  const what = { done: "できたと確認済み", not_yet: "まだと回答済み", breakdown: "分け直すと回答済み" }[reply.answer];
  return name + "は" + day + "に" + what;
}

function schedule(input: CallContextInput, consent: boolean): CallEvent[] {
  const allowed = safeForCall(input, true);
  const titles = new Map<number, string>();
  for (const event of consent ? input.eventTitles ?? [] : []) {
    if (allowed(event.title)) titles.set(Date.parse(event.start), event.title.replace(/[？?。！!「」]/gu, ""));
  }
  return input.plan.events.filter(e => !e.noTaskOnly && Date.parse(e.start) < Date.parse(e.end))
    .map(e => ({ start: Date.parse(e.start), end: Date.parse(e.end), title: titles.get(Date.parse(e.start)) || undefined }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function taskMaterials(input: CallContextInput, safe: (text: string) => boolean, consent: boolean): BriefTask[] {
  const now = Date.parse(input.now);
  const clean = (value?: string | null) => value && safe(value) ? value : undefined;
  const extras = new Map(input.subjects?.map(task => [task.id, task]));
  const starts = new Map(input.plan.decision.startBy.map(row => [row.taskId, row]));
  const result: BriefTask[] = [];
  const seen = new Set<string>();
  for (const task of [...input.tasks, ...input.subjects?.filter(t => t.status === "inbox") ?? []]) {
    if (task.status === "inbox" && !input.supportsTaskDecisions) continue;
    if (task.status === "done" || seen.has(task.id) || ("completed_at" in task && task.completed_at)) continue;
    seen.add(task.id);
    const detail = extras.get(task.id);
    const origin = detail?.source === "mcp" ? detail.origin : undefined;
    const progressNote = consent && origin?.kind === "chat" && origin.label === "初回の対話" ? clean(origin.excerpt) : undefined;
    const prepared = detail?.fm_task_preparations ?? task.fm_task_preparations;
    const prep = (id: string | null) => consent ? clean(prepared?.find(row => row.node_id === id)?.summary) : undefined;
    const actions = task.status === "open" && "fm_task_steps" in task ? taskActions(task).map(action => {
      const node = task.fm_task_nodes?.find(item => item.id === action.id);
      const parent = task.fm_task_nodes?.find(item => item.id === node?.parent_id);
      return {
        id: action.id, title: clean(action.title) ?? "作業", parent: clean(parent?.title),
        doneWhen: clean(detail?.fm_task_nodes?.find(item => item.id === action.id)?.done_criteria),
        preparation: prep(action.id), progress: node?.progress_percent,
      };
    }) : [];
    const first = actions[0]?.id;
    const start = starts.get(task.id);
    const startNote = start?.state === "today" ? "今日が始める日"
      : start?.state === "ahead" ? "遅くとも" + start.day.split("-").slice(1).map(Number).join("/") + "に始める" : undefined;
    const paused = input.pausedTasks?.has(task.id) || input.declined?.some(d => d.actionId === first && Date.parse(d.until) > now);
    result.push({
      id: task.id, ref: "t" + String(result.length + 1), status: task.status,
      title: clean(task.title) ?? "作業", goal: clean(task.goal), project: clean(detail?.project ?? task.project),
      deliverable: clean(detail?.brief?.deliverable), dueAt: task.due_at ?? undefined,
      noDeadlineConfirmed: !task.due_at && detail?.no_deadline_confirmed ? true : undefined,
      progressNote: actions[0]?.progress ? undefined : progressNote, startNote,
      plannedAt: "planned_at" in task ? task.planned_at ?? undefined : undefined, preparation: prep(null), actions, paused,
      started: first ? input.started?.has(first) : undefined,
      needsOutline: input.supportsTaskDecisions && task.status === "open" && "fm_task_steps" in task
        && !task.fm_task_nodes?.length && !task.fm_task_steps.length,
    });
  }
  return result;
}

export function briefMaterial(input: CallContextInput, options: Pick<BriefInput, "projection" | "history" | "short" | "focus" | "actionId" | "inactive" | "singleQuestion"> = {}): BriefInput {
  const { plan, timeZone, kind } = input;
  const now = Date.parse(input.now);
  const version = grantedAIVersion(input.profile);
  const consent = !!version;
  const safe = safeForCall(input);
  const events = schedule(input, version === AI_CONSENT_VERSION);
  const tasks = taskMaterials(input, safe, consent).filter(t => options.inactive
    ? typeof options.inactive !== "string" && t.id === options.inactive.taskId : !options.focus || t.id === options.focus);
  const at = (time: string | number) => clockTime(localMinuteOfDay(typeof time === "number" ? time : Date.parse(time), timeZone));
  const background = ["現在 " + localIso(now, timeZone), "寝る準備は" + at(plan.windDownAt) + "、就寝は" + at(plan.bedtimeAt)];
  const progressNote = consent && !options.short && !options.inactive && kind !== "intake"
    ? confirmedProgress(input, safe, options.focus) : undefined;
  if (progressNote) background.push(progressNote);
  if (!options.short && !options.inactive) {
    for (const event of events) background.push(eventName(event, timeZone) + "（" + at(event.start) + "〜" + at(event.end) + "）");
  }
  if (consent && !options.inactive) {
    if (version === AI_CONSENT_VERSION) {
      for (const { topic, text } of input.personalFacts ?? []) if (safe(text)) background.push(topics[topic] + " " + text);
    }
    const place = input.places?.find(p => Date.parse(p.start) <= now && now < Date.parse(p.end))
      ?? plan.events.find(e => e.place && Date.parse(e.start) <= now && now < Date.parse(e.end))?.place;
    if (place && PLACE_KIND_LABEL[place.kind]) background.push("いまいる場所は" + PLACE_KIND_LABEL[place.kind]);
    for (const memory of input.known?.place ?? []) if (safe(memory.body)) background.push("場所の記憶 " + memory.body);
  }
  return { kind, now, timeZone, tasks, events, background, progressNote, supportsTaskDecisions: input.supportsTaskDecisions ?? false, ...options };
}
