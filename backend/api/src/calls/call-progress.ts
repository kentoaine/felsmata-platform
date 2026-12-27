import { addDays, planDateFor, planDayStart } from "@felsmata/rhythm";
import { z } from "zod";
import { callerReply } from "./call-speech";
import type { PlanningTask } from "../models";
import { compact } from "../planning/placement-rule";

export const actionProgress = z.object({
  actionId: z.uuid(), actionTitle: z.string().min(1).max(120),
  previous: z.literal([0, 25, 50]), percent: z.literal([25, 50, 75]),
  pauseOn: z.iso.date().optional(),
});

type Action = NonNullable<PlanningTask["fm_task_nodes"]>[number];
interface Target { task: PlanningTask; action: Action }
const portions = new Map<string, 25 | 50 | 75>([
  ["25%", 25], ["4分の1", 25], ["四分の一", 25],
  ["50%", 50], ["半分", 50], ["5割", 50], ["五割", 50],
  ["75%", 75], ["4分の3", 75], ["四分の三", 75],
]);
const quantity = /^(.*?)(25%|50%|75%|半分|[5五]割|4分の[13]|四分の[一三])(?:まで)?(?:できた|出来た|できました|終わった|終わりました|進んだ|進みました|書いた|書きました|済んだ|やった)[よね]?$/u;
const correction = /^(?:あ、?|あれ、?)?(?:いや|違う|ちがう|やっぱり?|訂正|正しくは)[、,。]?/u;
const stopToday = /^今日は(?:もう)?(?:ここまで(?:にする|にします|にしたい)?|(?:ここで)?(?:おしまい|切り上げ(?:る|たい|ます)))$/u;
const resume = /^(?:あとで|後で|もう少し|このまま|もうちょっと)?(?:続ける|続けます|進める|やる)$/u;
const withdraw = /取り消|取消|撤回|(?:今|さっき)の(?:発言|話)?は?(?:なし|忘れ|無視)|まだだった|間違[えい]|違った|別の(?:タスク|作業|話|件)|冗談|未着手|やめて|キャンセル/u;

function targetFor(tasks: PlanningTask[], subject: string): Target | undefined {
  const key = subject.replace(/[がはを、,]$/u, "");
  if (key.length < 2) return;
  const matches = (label: string) => {
    const name = compact(label);
    return name === key || name.replace(/を(?:書く|作る|進める|仕上げる|読む)$/u, "") === key;
  };
  const candidates: Target[] = [];
  for (const task of tasks) {
    const actions = task.fm_task_nodes?.filter(node => node.is_action && !node.done_at) ?? [];
    if (matches(task.title) && actions.length !== 1) return;
    for (const action of actions) {
      if (matches(action.title) || matches(task.title)) candidates.push({ task, action });
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

interface CallTime { startedAt: string; timeZone: string }

function pauseDate(task: PlanningTask, { startedAt, timeZone }: CallTime) {
  if (task.planned_at && Date.parse(task.planned_at) >= Date.parse(startedAt)) return;
  const day = planDateFor(startedAt, timeZone);
  if (task.due_at && Date.parse(task.due_at) <= planDayStart(addDays(day, 1), timeZone)) return;
  return day;
}

export function spokenProgress(tasks: PlanningTask[], lines: string[], call: CallTime) {
  let found: Target | undefined;
  let percent: 25 | 50 | 75 | undefined;
  let only = true;
  let revising = false;
  let tail: "progress" | "pause" | undefined;
  for (const line of lines) {
    const statement = callerReply(line);
    if (!statement) {
      if (tail === "progress") tail = undefined;
      continue;
    }
    const parts = statement.replace(/パーセント/gu, "%")
      .split(/[。!]|[、,](?=いや|やっぱ|訂正|正しくは|今日は)|(?<=た)(?=今日は)/u);
    for (const part of parts.filter(Boolean)) {
      if (withdraw.test(part)) return;
      if (tail === "progress" && stopToday.test(part)) {
        tail = "pause";
        continue;
      }
      if (tail === "progress") tail = undefined;
      const words = part.replace(correction, "");
      revising ||= words !== part;
      if (!words) continue;
      if (tail === "pause" && resume.test(words)) {
        tail = undefined;
        revising = false;
        continue;
      }
      const match = quantity.exec(words);
      if (!match) {
        if (revising || (found && /半分|分の|%|割|違う|(?:でき|して|書い|進ん|終わっ)て?い?(?:ない|ません)/u.test(words))) return;
        only = false;
        continue;
      }
      const label = match[1] ?? "";
      const target = !label && revising ? found : targetFor(tasks, label);
      if (!target || (found && (target.action.id !== found.action.id || !revising))) return;
      found = target;
      percent = portions.get(match[2] ?? "");
      tail = "progress";
      revising = false;
    }
  }
  if (!found || !percent || revising) return;
  const { task, action } = found;
  const previous = action.progress_percent;
  if (previous === undefined || previous === 75 || previous >= percent) return;
  const subjects = new Set([task.title, action.title].map(compact));
  function repeats(item: { title: string; startAt?: string | null; dueAt?: string | null }) {
    if (item.startAt || item.dueAt) return false;
    const text = compact(item.title).replace(/パーセント/gu, "%").replace(/[。!]+$/u, "");
    if (subjects.has(text)) return true;
    const subject = quantity.exec(text)?.[1];
    return !!subject && targetFor(tasks, subject)?.action.id === action.id;
  }
  return {
    only, repeats, title: task.title, taskId: task.id,
    actionProgress: {
      actionId: action.id, actionTitle: action.title, previous, percent,
      pauseOn: only && tail === "pause" ? pauseDate(task, call) : undefined,
    },
  };
}
