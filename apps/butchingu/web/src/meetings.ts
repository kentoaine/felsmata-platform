import * as z from "zod/mini";
import { apiRequest, json, readJson } from "./api";
import { groupPath, listGroupMembers, memberLabels, unnamedMember, type Member } from "./tasks";

export interface MeetingDraft {
  title: string; startAt: string; endAt: string; meetingUrl: string | null; participantIds: string[];
}
export interface Meeting extends MeetingDraft {
  id: string; groupId: string; createdBy: string;
}
export interface MeetingData { meetings: Meeting[]; members: Member[]; hasMore: boolean }
export interface MeetingRepository {
  load(groupId: string, offset?: number): Promise<MeetingData>;
  get(groupId: string, id: string): Promise<Meeting>;
  googleImports(groupId: string): Promise<Set<string>>;
  create(groupId: string, draft: MeetingDraft, source?: { googleEventKey: string; userId: string }): Promise<void>;
  update(groupId: string, id: string, patch: Partial<MeetingDraft>): Promise<void>;
  remove(groupId: string, id: string): Promise<void>;
}

const id = z.string();
export const meetingTimestamp = z.iso.datetime({ offset: true });
export const meetingUrl = z.string().check(z.maxLength(2048),
  z.regex(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::[0-9]{1,5})?(?:[/?#][^\s\\\p{Cc}]*)?$/iu),
  z.refine(value => URL.canParse(value) && new URL(value).port !== "0"));
const meetingRow = z.object({
  id, group_id: id, title: z.string(), start_at: meetingTimestamp, end_at: meetingTimestamp, meeting_url: z.nullable(meetingUrl),
  created_by: id, participants: z.array(z.object({ user_id: id })),
});
const rows = z.object({ meetings: z.array(meetingRow), has_more: z.boolean() });
export const meetingPath = (group: string, id: string) => `${groupPath(group)}/meetings/${encodeURIComponent(id)}` as const;

function toMeeting(row: z.infer<typeof meetingRow>): Meeting {
  return {
    id: row.id, groupId: row.group_id, createdBy: row.created_by, title: row.title, startAt: row.start_at, endAt: row.end_at,
    meetingUrl: row.meeting_url, participantIds: row.participants.map(person => person.user_id),
  };
}

function body(draft: Partial<MeetingDraft>, googleEventKey?: string) {
  return { title: draft.title, start_at: draft.startAt, end_at: draft.endAt,
    meeting_url: draft.meetingUrl,
    ...(googleEventKey === undefined ? { participant_ids: draft.participantIds } : { google_event_key: googleEventKey }) };
}

export const meetingRepository: MeetingRepository = {
  async load(groupId, offset = 0) {
    const page = offset ? `?offset=${offset}` : "";
    const [data, { members }] = await Promise.all([
      readJson(apiRequest(`${groupPath(groupId)}/meetings${page}`), rows), listGroupMembers(groupId),
    ]);
    const names = memberLabels(members);
    return {
      meetings: data.meetings.filter(row => row.group_id === groupId).map(toMeeting), hasMore: data.has_more,
      members: members.filter(row => row.status === "active").map(row => ({
        id: row.user_id, role: row.role, name: names.get(row.user_id) ?? unnamedMember,
      })),
    };
  },
  async get(groupId, id) {
    const row = await readJson(apiRequest(meetingPath(groupId, id)), meetingRow);
    if (row.group_id !== groupId || row.id !== id) throw new Error("会議が見つかりません。");
    return toMeeting(row);
  },
  async googleImports(groupId) {
    const schema = z.object({ google_event_keys: z.array(z.string().check(z.regex(/^[0-9a-f]{64}$/))) });
    const data = await readJson(apiRequest(`${groupPath(groupId)}/meetings/google-imports`), schema);
    return new Set(data.google_event_keys);
  },
  async create(groupId, draft, source) {
    await apiRequest(`${groupPath(groupId)}/meetings`, json("POST", body(draft, source?.googleEventKey)), source?.userId);
  },
  async update(groupId, id, patch) {
    await apiRequest(meetingPath(groupId, id), json("PATCH", body(patch)));
  },
  async remove(groupId, id) {
    await apiRequest(meetingPath(groupId, id), { method: "DELETE" });
  },
};

const zone = { timeZone: "Asia/Tokyo" };
const date = new Intl.DateTimeFormat("sv-SE", zone);
const time = new Intl.DateTimeFormat("ja-JP", { ...zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
export const meetingDate = (value: string | number) => date.format(new Date(value));
export const meetingTime = (value: string) => time.format(new Date(value));
export function dateLabel(day: string) {
  const year = day.slice(0, 4) === meetingDate(Date.now()).slice(0, 4) ? undefined : "numeric";
  return new Intl.DateTimeFormat("ja-JP", { ...zone, year, month: "long", day: "numeric", weekday: "short" }).format(new Date(day));
}
export function timeRange(meeting: Pick<MeetingDraft, "startAt" | "endAt">, day: string) {
  const start = meetingDate(meeting.startAt) < day ? "前日" : "";
  const end = meetingDate(meeting.endAt) > day ? "翌" : "";
  return `${start}${meetingTime(meeting.startAt)}〜${end}${meetingTime(meeting.endAt)}`;
}

export const dayMs = 86_400_000;
export function meetingIssues(title: string, start: number, end: number, url: string) {
  return {
    tooLong: [...title.trim()].length > 120,
    badTime: !(end > start && end - start <= dayMs),
    badLink: Boolean(url.trim() && !meetingUrl.safeParse(url.trim()).success),
  };
}

export function nextMeetingRefresh(now: Date, meetings: Meeting[]) {
  const current = now.getTime();
  let next = Date.parse(`${meetingDate(current)}T00:00:00+09:00`) + dayMs;
  for (const meeting of meetings) {
    const end = Date.parse(meeting.endAt);
    if (end > current && end < next) next = end;
  }
  return next - current;
}
