import { localMinuteOfDay, type DayDecision } from "@felsmata/rhythm";
import { contextText } from "../memory/context-items";
import type { DayPlanInput } from "./day-plan";
import { suitableMemory } from "../memory/life-context";

export function clockTime(minute: number) {
  return String(Math.floor(minute / 60) % 24) + "時" + (minute % 60 ? String(minute % 60) + "分" : "");
}

export function canQuoteTask(title: string) {
  const text = title.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  return contextText(title) && suitableMemory(title)
    && !/怠け|なまけ|怠惰|[サさ][ボぼ][るっらり]|だらしな|お前|おまえ|のせい|やる気がな|反省しろ|余裕|点数/u.test(text)
    && !/(?:休み|休憩|趣味|寝る時間).*(?:削|減ら|諦め|我慢)|\{\{|\}\}/u.test(text);
}

export function subject(title: string) {
  const clean = title.replace(/[「」『』。！？!?\p{Cc}\p{Cf}]/gu, "").trim();
  return clean && canQuoteTask(title) ? "「" + Array.from(clean).slice(0, 24).join("") + "」" : "作業";
}

const outlookText = { short: "時間が足りない", tight: "余白が少ない", ok: "時間内に収まる", overdue: "期限を過ぎている", unknown: "まだ見通せない" };

type ComparedPlan = Pick<DayDecision, "blocks" | "next" | "outlooks">;

export function planChange(before: ComparedPlan, after: ComparedPlan, input: DayPlanInput) {
  const time = (at: number) => clockTime(localMinuteOfDay(at, input.timeZone));
  const title = (taskId: string) => subject(input.tasks.find(task => task.id === taskId)?.title ?? "");
  for (const row of after.outlooks) {
    const prev = before.outlooks.find(t => t.taskId === row.taskId);
    if (prev && row.shortageMinutes !== prev.shortageMinutes && row.outlook !== "unknown" && prev.outlook !== "unknown") {
      return { what: title(row.taskId), outcome: `${title(row.taskId)}の不足が${String(prev.shortageMinutes)}分から${String(row.shortageMinutes)}分に変わる。` };
    }
    if (prev?.outlook !== row.outlook) {
      return { what: title(row.taskId), outcome: `${title(row.taskId)}は${outlookText[row.outlook]}。` };
    }
  }
  const next = after.next;
  const was = "block" in before.next ? before.next.block : undefined;
  if ("block" in next && next.block.actionId !== was?.actionId) {
    const what = subject(next.block.title);
    return { what, outcome: `次は${what}になる。` };
  }
  for (const b of before.blocks) {
    const same = after.blocks.find(a => a.actionId === b.actionId && a.part.index === b.part.index);
    const what = subject(b.title);
    if (!same) return { what, outcome: `${what}の${time(b.start)}の枠を外す。` };
    if (time(same.start) !== time(b.start)) return { what, outcome: `${what}の開始が${time(b.start)}から${time(same.start)}に移る。` };
    if (time(same.end) !== time(b.end)) return { what, outcome: `${what}の終わりが${time(b.end)}から${time(same.end)}に変わる。` };
  }
  const added = after.blocks.find(a => !before.blocks.some(b => b.actionId === a.actionId && b.part.index === a.part.index));
  if (added) return { what: subject(added.title), outcome: `${time(added.start)}から${subject(added.title)}を入れる。` };
  return { what: "", outcome: "計画はそのまま。" };
}
