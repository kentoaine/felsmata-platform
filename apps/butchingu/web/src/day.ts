export const dayMs = 86_400_000;
export const tokyo = { timeZone: "Asia/Tokyo" } as const;
const planDayOffset = 4 * 3_600_000;
const date = new Intl.DateTimeFormat("ja-JP", { ...tokyo, month: "numeric", day: "numeric", weekday: "short" });
const clock = new Intl.DateTimeFormat("en-US", { ...tokyo, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric" });
const time = new Intl.DateTimeFormat("ja-JP", { ...tokyo, hour: "numeric", minute: "2-digit" });

export function todayLabel(now: Date) {
  const parts = date.formatToParts(now.getTime() - planDayOffset);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("month")}月${part("day")}日（${part("weekday")}）`;
}

export function msUntilNextDay(now: Date, boundary: "plan" | "calendar" = "plan") {
  const parts = clock.formatToParts(now.getTime() - (boundary === "plan" ? planDayOffset : 0));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === type)?.value);
  const elapsed = ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + now.getUTCMilliseconds();
  return dayMs - elapsed;
}

export const timeLabel = (iso: string) => time.format(new Date(iso));
