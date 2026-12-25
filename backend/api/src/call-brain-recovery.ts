import { localDate, planDateFor } from "@felsmata/rhythm";
import { CONFIRM_OFFER, heardOffers } from "./call-brain-history";
import { spokenTitle } from "./call-brain-speech";
import { taskSpeech } from "./call-task-speech";
import { MINUTE } from "./day-projection";
import type { PlanningTask } from "./models";
import { compact } from "./placement-rule";
import { taskActions } from "./task-actions";

const scheduled = /(?:^|[。?.])((?:今日|明日|起きてからの|\d+月\d+日)\d+時(?:\d+分)?)から(「[^」]+」)を\d+分。(?:この順なら締切に間に合う見込みやよ。)?$/u;
const moved = /(?:^|[。?.])(「[^」]+」)を((?:今日|明日|起きてからの|\d+月\d+日)\d+時(?:\d+分)?)に回すと、「[^」]+」が締切に間に合う見込みやよ。$/u;
const extended = /(?:^|[。?.])(「[^」]+」)の締切を\d+日延ばして((?:今日|明日|起きてから|(?:\d+年)?\d+月\d+日)(?:の?\d+時(?:\d+分)?)?)にできれば、収まる見込みやよ。$/u;

function spokenChange(text: string) {
  const start = scheduled.exec(text);
  if (start) return { title: start[2], at: start[1], field: "startAt" } as const;
  const move = moved.exec(text);
  if (move) return { title: move[1], at: move[2], field: "startAt" } as const;
  const due = extended.exec(text);
  if (due) return { title: due[1], at: due[2], field: "dueAt" } as const;
}

export function recoverOffers(transcript: string, tasks: PlanningTask[], started: number, zone: string) {
  const heard = heardOffers(transcript);
  const recovered = new Map<string, { taskId: string; startAt?: string; dueAt?: string }>();
  const first = tasks.map(task => ({ task, title: compact(spokenTitle(taskActions(task)[0]?.title ?? "")) }));
  for (const [text, { response }] of [...heard].sort((a, b) => a[1].order - b[1].order)) {
    if (!response) continue;
    const change = spokenChange(text.slice(0, -CONFIRM_OFFER.length));
    if (!change?.at || !change.title) continue;
    const matches = first.filter(item => item.title === change.title);
    const task = matches.length === 1 ? matches[0]?.task : undefined;
    if (!task) continue;
    const wake = change.at.startsWith("起きてから");
    const day = wake ? planDateFor(new Date(started).toISOString(), zone) : localDate(started, zone);
    const time = change.at.replace(/^起きてからの?/u, "明日");
    const reply = change.field === "startAt" ? time + "から" : "締切は" + time;
    const read = taskSpeech([reply], [task.title], day, zone);
    const at = read(task.title)?.[change.field];
    if (!at || at < Math.floor(started / MINUTE) * MINUTE) continue;
    recovered.set(task.id, { taskId: task.id, [change.field]: new Date(at).toISOString() });
  }
  return [...recovered.values()];
}
