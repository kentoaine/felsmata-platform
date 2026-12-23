import { localMinuteOfDay, type DayDecision } from "@felsmata/rhythm";
import { clockTime, subject } from "./question-text";

const HOUR = 60 * 60_000;

/** 取りかかりの電話の最初のひと言。過ぎた約束には触れず、次の一歩と始めるかどうかの二択だけにする。 */
export function startQuestion({ next }: DayDecision, now: number, timeZone: string) {
  if (!("block" in next)) return;
  const { block } = next;
  const title = subject(block.title);
  const start = clockTime(localMinuteOfDay(block.start, timeZone));
  const minutes = `${String((block.end - block.start) / 60_000)}分`;
  const due = block.reasons.find(reason => reason.kind === "due_soon");
  const fact = due && due.dueAt > now ? `締切まであと${String(Math.max(1, Math.floor((due.dueAt - now) / HOUR)))}時間。` : "";
  const ready = next.kind === "start";
  return {
    text: fact + (ready ? `${title}を${minutes}だけ、いま始める？` : `${start}から${title}を${minutes}、これで始められそう？`),
    options: [
      { label: ready ? "いま始める" : "その時間に始める", outcome: `${title}を${ready ? "いま" : start}から${minutes}。` },
      { label: "今はしない", outcome: "計画はそのまま。" },
    ],
  };
}
