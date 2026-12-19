import { useEffect, useState } from "react";
import { CalendarDays, MessageCircle, Pencil, Plus, Video } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useDayRefresh } from "./dayRefresh";
import { CalendarImport } from "./CalendarImport";
import { calendarSignIn, forgetCalendarCallback, returningToMeetings } from "./calendar-oauth";
import { MeetingEditor } from "./MeetingEditor";
import {
  dateLabel, meetingDate, meetingRepository, nextMeetingRefresh, timeRange,
  type Meeting, type MeetingData, type MeetingRepository,
} from "./meetings";
import type { Member } from "./tasks";
import "./tasks.css";
import "./meetings.css";
import { PageHeader } from "./PageHeader";

interface Props {
  groupId: string; userId: string; teamName?: string; googleLogin?: boolean; readOnly?: boolean; repository?: MeetingRepository;
}

function byDay(meetings: Meeting[], today: string) {
  const days = new Map<string, Meeting[]>();
  const midnight = Date.parse(`${today}T00:00:00+09:00`);
  const sorted = [...meetings].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.id.localeCompare(b.id));
  for (const meeting of sorted) {
    if (Date.parse(meeting.endAt) <= midnight) continue;
    const start = meetingDate(meeting.startAt);
    const day = start < today ? today : start;
    const list = days.get(day) ?? [];
    list.push(meeting);
    days.set(day, list);
  }
  return days;
}

function MeetingCard({ meeting, members, day, readOnly, edit }: {
  meeting: Meeting; members: Member[]; day: string; readOnly?: boolean; edit?: () => void;
}) {
  const navigate = useNavigate();
  const people = members.filter(member => meeting.participantIds.includes(member.id));
  const ended = Date.parse(meeting.endAt) <= Date.now();
  const path = `/t/${encodeURIComponent(meeting.groupId)}/meetings/${encodeURIComponent(meeting.id)}/muripo`;
  return <article className="meeting-card" aria-labelledby={`meeting-${meeting.id}`}>
    <div className="task-spread">
      <time dateTime={meeting.startAt}>{timeRange(meeting, day)}</time>
      {meeting.meetingUrl
        ? <a className="meeting-link" href={meeting.meetingUrl} rel="noopener noreferrer" target="_blank"><Video aria-hidden="true" />会議リンクあり</a>
        : <span className="meeting-link">会議リンクなし</span>}
    </div>
    <h3 id={`meeting-${meeting.id}`}>{meeting.title}</h3>
    <small className="meeting-people">{people.length ? people.map((member, index) =>
      <span key={member.id}>{member.name}{index < people.length - 1 && "、"}</span>) : "参加者なし"}</small>
    <footer className="task-actions">
      {ended && <small>終了</small>}
      {edit && <button onClick={edit}><Pencil aria-hidden="true" />編集</button>}
      {!ended && !readOnly && <button className="muripo" onClick={() => void navigate(path)}><MessageCircle aria-hidden="true" />無理ぽ</button>}
    </footer>
  </article>;
}

export function MeetingsPage({ groupId, userId, teamName, googleLogin, readOnly, repository = meetingRepository }: Props) {
  const [data, setData] = useState<MeetingData | null>();
  const [editing, setEditing] = useState<Meeting | "new" | null>(null);
  const [importing, setImporting] = useState(() => Boolean(googleLogin && !readOnly && returningToMeetings(groupId)));
  const [authorizing, setAuthorizing] = useState(false);
  const [calendarError, setCalendarError] = useState("");
  const [request, setRequest] = useState({ tick: 0, offset: 0 });
  const [more, setMore] = useState<"loading" | "failed">();
  const tick = useDayRefresh(!editing && !importing, now => nextMeetingRefresh(now, data?.meetings ?? []));
  const reload = () => setRequest({ tick, offset: 0 });
  useEffect(() => {
    let active = true;
    const offset = request.tick === tick ? request.offset : 0;
    if (!offset) setData(undefined);
    setMore(offset ? "loading" : undefined);
    void repository.load(groupId, offset).then(result => {
      if (!active) return;
      setMore(undefined);
      if (!result.members.some(member => member.id === userId)) {
        setData(null);
        return;
      }
      setData(previous => {
        const meetings = new Map((offset && previous ? previous.meetings : []).map(meeting => [meeting.id, meeting]));
        for (const meeting of result.meetings) if (meeting.groupId === groupId) meetings.set(meeting.id, meeting);
        return { ...result, meetings: Array.from(meetings.values()) };
      });
    }, () => {
      if (!active) return;
      if (offset) setMore("failed");
      else setData(null);
    });
    return () => { active = false; };
  }, [groupId, userId, repository, tick, request]);

  async function authorize() {
    if (authorizing) return;
    setAuthorizing(true);
    setCalendarError("");
    try {
      window.location.assign(await calendarSignIn(groupId, userId));
    } catch {
      setCalendarError("Google カレンダーに接続できませんでした。");
    } finally {
      setAuthorizing(false);
    }
  }

  if (!data) return <main className="content task-page"><PageHeader title="会議" Icon={CalendarDays} />{data === null
    ? <div role="alert">会議を読み込めませんでした。<button onClick={reload}>再試行</button></div>
    : <p role="status">会議を読み込み中</p>}</main>;

  const members = data.members.map(member => member.id === userId ? { ...member, name: member.name + "（あなた）" } : member);
  const owner = members.some(member => member.id === userId && member.role === "owner");
  const today = meetingDate(Date.now());
  const days = byDay(data.meetings, today);
  const register = !readOnly && !editing && !importing && <div className="task-actions meeting-actions">
    {googleLogin
      ? <button disabled={authorizing} onClick={() => void authorize()}>Google カレンダーから読み込む</button>
      : <small>Google カレンダーの読み込みは、Google でログインしたときに使えます。</small>}
    <button className="primary" disabled={authorizing} onClick={() => setEditing("new")}>
      <Plus aria-hidden="true" />会議を登録</button>
  </div>;
  return <main className="content task-page meetings-page">
    <PageHeader title="会議" Icon={CalendarDays}>{days.size > 0 && register}</PageHeader>
    {!days.size && <div className="meeting-empty">{readOnly ? <small>会議はありません</small> : <>
      <p className="page-note">これからの会議はありません。登録すると、出にくい会議に無理ぽで連絡文を用意できます。</p>
      {register}
    </>}</div>}
    {calendarError && <p role="alert">{calendarError}</p>}
    {googleLogin && !readOnly && importing && <CalendarImport groupId={groupId} userId={userId} teamName={teamName}
      repository={repository} onClose={changed => {
        forgetCalendarCallback(groupId);
        setImporting(false);
        if (changed) reload();
      }} />}
    {Array.from(days, ([day, meetings]) => <section key={day} aria-labelledby={`day-${day}`}>
      <header className="meeting-day">
        <h2 id={`day-${day}`}>{day === today && "今日・"}{dateLabel(day)}</h2><small>{meetings.length}件</small>
      </header>
      <div className="meeting-grid">
        {meetings.map(meeting => <MeetingCard key={meeting.id} meeting={meeting} members={members} day={day} readOnly={readOnly}
          edit={!readOnly && (owner || meeting.createdBy === userId) ? () => setEditing(meeting) : undefined} />)}
      </div>
    </section>)}
    {data.hasMore && <div className="task-actions">
      {more === "failed" && <small role="alert">続きを読み込めませんでした。</small>}
      <button disabled={more === "loading"} onClick={() => setRequest({ tick, offset: data.meetings.length })}>
        {more === "failed" ? "再試行" : "さらに表示"}</button>
    </div>}
    {!readOnly && editing && <MeetingEditor groupId={groupId} members={members} meeting={editing === "new" ? undefined : editing}
      repository={repository} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
  </main>;
}
