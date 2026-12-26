import { z } from "zod";
import type { Db } from "../db";
import { groupFilter } from "./group-http";
import { heavyReason, joining, meetingColumns, meetingTime, type weeklyLoad } from "./group-load";

const candidate = meetingTime.extend({ id: z.uuid(), title: z.string() });

function bySize(duration: number, people: number) {
  if (people <= 2) return "reschedule";
  return duration >= 60 * 60_000 ? "decline" : "async";
}

type Member = Awaited<ReturnType<typeof weeklyLoad>>["members"][number];

export async function declineSuggestions(db: Db, groupId: string, me: Member, now: number) {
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
    return [{ meetingId: id, title, startsAt: start_at, endsAt: end_at, start, duration, people: people.length }];
  }).sort((a, b) => b.duration - a.duration || a.start - b.start || a.meetingId.localeCompare(b.meetingId));
  return ranked.map(({ meetingId, title, startsAt, endsAt, duration, people }) => ({
    meetingId, title, startsAt, endsAt, suggestion: bySize(duration, people), reason,
  }));
}
