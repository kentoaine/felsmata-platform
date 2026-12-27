import type { Outlook } from "@felsmata/rhythm";
import { MINUTE } from "../../planning/day-projection";
import type { PlaceTag } from "../../planning/place-preferences";

export const PLACE_KIND_LABEL: Record<PlaceTag["kind"], string> = { home: "自宅", work: "学校・職場", away: "出先", other: "" };

export function placeChange(kind: string, minutes: number) {
  const label = Object.entries(PLACE_KIND_LABEL).find(([key]) => key === kind)?.[1];
  const extra = "、今日にあと" + String(minutes) + "分";
  return label === undefined ? "作業場所を変えて" + extra + "取れたら、" : (label || "その他の場所") + "でやると" + extra + "取れるよ。";
}

export function deadlineWindow(row: Outlook, now: number) {
  const time = row.dueAt - now;
  if (time <= 0 || time >= row.remainingMinutes * MINUTE) return;
  const available = time < MINUTE ? "1分未満" : String(Math.floor(time / MINUTE)) + "分";
  return "締切まであと" + available + "で、作業は" + String(row.remainingMinutes) + "分かかる見込みやよ。";
}
