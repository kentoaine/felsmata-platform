import { z } from "zod";
import { missedLabel, preferredTime, type MissedRule } from "./scheduling/ring-history";

const minute = z.number().int().min(0).max(1439);

export const callRule = z.union([
  z.strictObject({ kind: z.literal("morning"), minutes: z.number().int().min(240).max(780) }),
  z.strictObject({ kind: z.literal("evening"), minutes: z.number().int().min(1080).max(1560) }),
  z.strictObject({ kind: z.enum(["stopMorning", "stopEvening"]) }),
  z.strictObject({
    kind: z.literal("avoid"),
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).describe("毎週の曜日。日曜=1、水曜=4、土曜=7"),
    startMinute: minute,
    endMinute: minute,
    blocksTasks: z.boolean().describe("本人が作業もできないと明言したときだけ true"),
  }).refine((rule) => rule.startMinute !== rule.endMinute),
]);

type Rule = z.infer<typeof callRule>;
const orderedDays = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, "0")}`;
}

export function ruleTitle(rule: Rule | MissedRule): string {
  switch (rule.kind) {
    case "missed": {
      const label = missedLabel(rule.weekday, rule.callKind);
      const preferred = preferredTime(rule);
      if (preferred !== null) {
        const time = preferred >= 1440 ? `翌${clock(preferred - 1440)}` : clock(preferred);
        return rule.callKind === "evening" ? `${label}の電話を${time}に近づける` : `${label}の電話を${time}ごろにする`;
      }
      if (rule.callKind === "morning" && rule.reason === "sleeping") return `${label}の電話を30分おそくする`;
      const reason = {
        sleeping: "寝ていた", commuting: "移動中", busy: "手が離せなかった", unnoticed: "気づかなかった", other: "その他の理由",
      }[rule.reason];
      return `${label}は${reason}（記録だけ）`;
    }
    case "morning": return `朝の電話を ${clock(rule.minutes)} に`;
    case "evening": return `夜の電話を ${clock(rule.minutes)} に`;
    case "stopMorning": return "朝の電話を止める";
    case "stopEvening": return "夜の電話を止める";
    case "avoid": {
      const days = orderedDays(rule.weekdays).map((day) => "日月火水木金土"[day - 1]).join("");
      const interval = `${clock(rule.startMinute)}〜${clock(rule.endMinute)}`;
      return `${days} ${interval} ${rule.blocksTasks ? "電話と作業" : "電話"}を避ける`;
    }
  }
}

export function lastRuleOnly<T extends { detail: { callRule: Rule | MissedRule | null } }>(rows: T[]): T[] {
  const key = (rule: Rule | MissedRule) => rule.kind === "missed" ? `${rule.callKind}:${String(rule.weekday)}` : rule.kind === "avoid"
    ? `${orderedDays(rule.weekdays).join(",")}:${String(rule.startMinute)}:${String(rule.endMinute)}`
    : rule.kind === "morning" || rule.kind === "stopMorning" ? "morning" : "evening";
  const last = new Map<string, T>();
  for (const row of rows) if (row.detail.callRule) last.set(key(row.detail.callRule), row);
  return rows.filter((row) => !row.detail.callRule || last.get(key(row.detail.callRule)) === row);
}
