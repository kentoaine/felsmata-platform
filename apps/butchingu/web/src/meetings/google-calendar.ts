import * as z from "zod/mini";
import { takeCalendarToken } from "../auth/calendar-oauth";
import { dayMs } from "../day";
import { meetingIssues, meetingTimestamp, meetingUrl, type MeetingDraft } from "./meetings";

const text = z.nullish(z.string());
const instant = z.nullish(z.object({ date: text, dateTime: text }));
const event = z.object({
  id: z.string(), iCalUID: text, originalStartTime: instant, status: text, summary: text,
  start: instant, end: instant, endTimeUnspecified: z.optional(z.boolean()), hangoutLink: text,
  conferenceData: z.nullish(z.object({
    entryPoints: z.optional(z.array(z.object({ entryPointType: text, uri: text }))),
  })),
});
const page = z.object({ items: z.optional(z.array(event)), nextPageToken: text });
const fields = "nextPageToken,items(id,iCalUID,originalStartTime(date,dateTime),status,summary,start(date,dateTime),"
  + "end(date,dateTime),endTimeUnspecified,hangoutLink,conferenceData(entryPoints(entryPointType,uri)))";

export interface CalendarMeeting {
  key: string; draft: MeetingDraft; reason: string;
}

function instantMs(value: string) {
  return meetingTimestamp.safeParse(value).success ? Date.parse(value) : NaN;
}

async function eventKey(groupId: string, item: z.infer<typeof event>) {
  const original = item.originalStartTime;
  const occurrence = original?.dateTime ? instantMs(original.dateTime) : original?.date;
  const identity = item.iCalUID && (!original || occurrence !== undefined && !Number.isNaN(occurrence))
    ? ["ical", item.iCalUID, occurrence] : ["google", item.id];
  const bytes = new TextEncoder().encode(JSON.stringify([groupId, ...identity]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function candidate(groupId: string, item: z.infer<typeof event>, from: number, to: number) {
  if (item.status === "cancelled" || item.start?.date || item.end?.date) return;
  const startAt = item.start?.dateTime ?? "";
  const endAt = item.end?.dateTime ?? "";
  const start = instantMs(startAt);
  const end = instantMs(endAt);
  if (start < from || start >= to) return;
  const title = item.summary?.trim() ?? "";
  const video = item.conferenceData?.entryPoints?.filter(entry => entry.entryPointType === "video") ?? [];
  const links = [item.hangoutLink, ...video.map(entry => entry.uri)].map(link => link?.trim()).filter(Boolean);
  const url = links.find(link => meetingUrl.safeParse(link).success) ?? links[0] ?? "";
  const { tooLong, badTime, badLink } = meetingIssues(title, start, end, url);
  const reason = !title ? "題名がありません" : tooLong ? "題名が120字を超えています"
    : item.endTimeUnspecified || !Number.isFinite(start) || !Number.isFinite(end) ? "日時を確認できません"
    : badTime ? end > start ? "24時間を超えています" : "終了が開始より後ではありません"
    : badLink ? "会議リンクの形式が正しくありません" : "";
  const key = await eventKey(groupId, item);
  return { key, reason, draft: { title, startAt, endAt, meetingUrl: url || null, participantIds: [] } };
}

export async function readGoogleCalendar(groupId: string, userId: string, signal: AbortSignal) {
  const token = await takeCalendarToken(groupId, userId);
  const from = Date.now();
  const to = from + 14 * dayMs;
  const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
  url.search = new URLSearchParams({
    timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
    singleEvents: "true", showDeleted: "false", orderBy: "startTime", fields,
  }).toString();
  const results = new Map<string, CalendarMeeting>();
  const pages = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch(url.href, {
      headers: { Authorization: `Bearer ${token}` }, redirect: "error", credentials: "omit",
      referrerPolicy: "no-referrer", cache: "no-store", signal,
    });
    if (!response.ok) throw new Error("予定を読み込めませんでした。");
    const { items = [], nextPageToken } = page.parse(await response.json());
    const rows = await Promise.all(items.map(item => candidate(groupId, item, from, to)));
    for (const row of rows) if (row) results.set(row.key, row);
    if (!nextPageToken) return Array.from(results.values());
    if (pages.has(nextPageToken)) throw new Error("予定の続きを読み込めませんでした。");
    pages.add(nextPageToken);
    url.searchParams.set("pageToken", nextPageToken);
  }
}
