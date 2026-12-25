import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";
import { groupPath, memberName } from "./tasks";

// 他人に見せる段階だけを扱う。点数・回復の軸・実測値は API の応答に無く、来たら strictObject が拒む。
const level = z.enum(["good", "steady", "low"]);
export type Level = z.infer<typeof level>;
export type Band = "high" | "mid" | "low";
export interface Axes { sleep: Band | null; schedule: Band | null }
export type MemberCondition = { id: string; name: string } & (
  | { state: "hidden" | "waiting" }
  | { state: "shared"; level: Level; axes: Axes | null; updatedAt: string }
);
export interface ConditionRepository { load(groupId: string): Promise<MemberCondition[]> }

export const levelLabels: Record<Level, string> = { good: "余裕あり", steady: "いつもどおり", low: "余裕は少なめ" };
export const stateLabels = { waiting: "更新待ち", hidden: "非公開" };
export const axisLabels = {
  sleep: { name: "睡眠", bands: { high: "長め", mid: "基準付近", low: "短め" } },
  schedule: { name: "予定", bands: { high: "ゆとりあり", mid: "ゆとり少なめ", low: "ゆとりほぼなし" } },
} satisfies Record<keyof Axes, { name: string; bands: Record<Band, string> }>;

const id = z.string(), band = z.nullable(z.enum(["high", "mid", "low"]));
const rows = z.object({ members: z.array(z.discriminatedUnion("state", [
  z.strictObject({ user_id: id, state: z.enum(["hidden", "waiting"]) }),
  z.strictObject({
    user_id: id, state: z.literal("shared"), level,
    axes: z.nullable(z.strictObject({ sleep: band, schedule: band })), updated_at: z.iso.datetime({ offset: true }),
  }),
])) });

export const conditionRepository: ConditionRepository = {
  async load(groupId) {
    const { members } = await readJson(apiRequest(`${groupPath(groupId)}/conditions`), rows);
    return members.map(row => {
      const member = { id: row.user_id, name: memberName(row.user_id) };
      return row.state === "shared"
        ? { ...member, state: row.state, level: row.level, axes: row.axes, updatedAt: row.updated_at }
        : { ...member, state: row.state };
    });
  },
};

const dayMs = 86_400_000;
const count = z.int().check(z.nonnegative());
const totals = {
  userId: z.string().check(z.minLength(1)), meetingMinutes: count, dueTasks: count, openTasks: count,
  load: z.enum(["light", "normal", "heavy"]),
};
const memberLoad = z.discriminatedUnion("share", [
  z.strictObject({ ...totals, share: z.enum(["hidden", "waiting"]) }),
  z.strictObject({ ...totals, share: z.literal("shared"), level: z.optional(level) }),
]).check(z.refine(row => row.dueTasks <= row.openTasks));
const weeklyLoad = z.strictObject({
  week: z.strictObject({ start: z.iso.date(), end: z.iso.date() }).check(z.refine(({ start, end }) =>
    new Date(start).getUTCDay() === 1 && Date.parse(end) - Date.parse(start) === 6 * dayMs)),
  members: z.array(memberLoad).check(z.refine(rows => new Set(rows.map(row => row.userId)).size === rows.length)),
});
export type WeeklyLoadData = z.infer<typeof weeklyLoad>;
export interface WeeklyLoadRepository { load(groupId: string, week?: string): Promise<WeeklyLoadData> }
export const weeklyLoadRepository: WeeklyLoadRepository = {
  load(groupId, week) {
    const query = week === undefined ? "" : `?week=${encodeURIComponent(week)}`;
    return readJson(apiRequest(`${groupPath(groupId)}/load${query}`), weeklyLoad);
  },
};

const order = ["low", "steady", "good", "waiting", "hidden"] as const;
const rank = (member: MemberCondition) => order.indexOf(member.state === "shared" ? member.level : member.state);
export const sortConditions = (members: readonly MemberCondition[]) =>
  [...members].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ja"));

const tokyo = { timeZone: "Asia/Tokyo" } as const;
const dayStartsAtHour = 4;
export function todayLabel(now: Date) {
  const parts = new Intl.DateTimeFormat("ja-JP", { ...tokyo, month: "numeric", day: "numeric", weekday: "short" })
    .formatToParts(new Date(now.getTime() - dayStartsAtHour * 3_600_000));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("month")}月${part("day")}日（${part("weekday")}）`;
}
export function msUntilNextDay(now: Date, startHour = dayStartsAtHour) {
  const parts = new Intl.DateTimeFormat("en-US", { ...tokyo, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(new Date(now.getTime() - startHour * 3_600_000));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === type)?.value);
  const elapsed = ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + now.getUTCMilliseconds();
  return dayMs - elapsed;
}
export const timeLabel = (iso: string) =>
  new Intl.DateTimeFormat("ja-JP", { ...tokyo, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
