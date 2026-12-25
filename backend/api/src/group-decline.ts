import { z } from "zod";
import type { Db } from "./db";
import type { Env } from "./env";
import { groupFilter } from "./group-http";
import { heavyReason, joining, meetingColumns, meetingTime, type weeklyLoad } from "./group-load";
import { withinDeadline } from "./http";
import { askChoice } from "./jev";
import { currentConsents, muripoConsent } from "./muripo-consent";

const candidate = meetingTime.extend({ id: z.uuid(), title: z.string() });
const size = z.strictObject({ duration: z.enum(["short", "long"]), people: z.enum(["pair", "group"]) });
type Size = z.infer<typeof size>;
const criteria = {
  reschedule: "少人数で日程を変えやすく、その場での相談が大切なとき。",
  async: "短い打ち合わせで、文面での確認に置き換えやすいとき。",
  decline: "人数が多く長い会議で、欠席を相談するのが妥当なとき。",
};

function bySize({ duration, people }: Size) {
  if (people === "pair") return "reschedule";
  return duration === "long" ? "decline" : "async";
}

async function choose(db: Db, env: Env, userId: string, sizes: Record<string, Size>) {
  if (!env.TYPESAFE_API_KEY?.trim()) return;
  const allowed = await withinDeadline(1500, async signal => {
    const query = `user_id=eq.${userId}&select=${Object.keys(muripoConsent.shape).join(",")}`;
    const [consent] = await db.select("fm_profiles", query, muripoConsent, signal);
    if (!currentConsents(consent).judge) return false;
    const { success } = await env.GROUP_LIMITER.limit({ key: "muripo:" + userId });
    return success;
  });
  if (!allowed) return;
  const questions = Object.fromEntries(Object.keys(sizes).map(key => [key, {
    instructions: `参加の負担を軽くする案を ${key} の会議について選ぶ。long は60分以上、pair は2人以下。出欠は本人が決める。`,
    criteria,
  }]));
  return askChoice(env, { questions, state: z.record(z.string(), size), timeoutMs: 2500 }, () => sizes);
}

type Member = Awaited<ReturnType<typeof weeklyLoad>>["members"][number];

export async function declineSuggestions(db: Db, env: Env, groupId: string, me: Member, now: number) {
  const reason = heavyReason(me);
  if (!reason) return [];
  const until = now + 7 * 86_400_000;
  const query = `select=id,title,${meetingColumns},mine:fm_group_meeting_participants!inner()`
    + `&${groupFilter(groupId)}&mine.user_id=eq.${me.userId}&start_at=gt.${new Date(now).toISOString()}`
    + `&start_at=lte.${new Date(until).toISOString()}&order=start_at.asc,id.asc`;
  const meetings = await db.selectAll("fm_group_meetings", query, candidate);
  const ranked = meetings.flatMap(({ id, title, start_at, end_at, participants }) => {
    const start = Date.parse(start_at);
    const people = participants.filter(joining);
    if (start <= now || start > until || !people.some(p => p.user_id === me.userId)) return [];
    const duration = Date.parse(end_at) - start;
    const shape: Size = { duration: duration >= 60 * 60_000 ? "long" : "short", people: people.length <= 2 ? "pair" : "group" };
    return [{ meetingId: id, title, startsAt: start_at, endsAt: end_at, start, duration, shape, key: shape.duration + "_" + shape.people }];
  }).sort((a, b) => b.duration - a.duration || a.start - b.start || a.meetingId.localeCompare(b.meetingId));
  if (!ranked.length) return [];
  const choices = await choose(db, env, me.userId, Object.fromEntries(ranked.map(m => [m.key, m.shape])));
  return ranked.map(({ meetingId, title, startsAt, endsAt, key, shape }) => ({
    meetingId, title, startsAt, endsAt, suggestion: choices?.[key] ?? bySize(shape), reason,
  }));
}
