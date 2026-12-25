import { useEffect, useRef, useState } from "react";
import { CalendarDays, MessageCircle, Pencil, Plus, Video } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { ApiRequestError } from "./api";
import { useDayRefresh } from "./dayRefresh";
import { CalendarImport } from "./CalendarImport";
import { DeclineSuggestions } from "./DeclineSuggestions";
import { calendarSignIn, forgetCalendarCallback, returningToMeetings } from "./calendar-oauth";
import { MeetingEditor } from "./MeetingEditor";
import { muripoPath } from "./muripo";
import {
  attendanceLabels, attendanceOptions, dateLabel, meetingDate, meetingRepository, nextMeetingRefresh, timeRange,
  type Attendance, type Meeting, type MeetingData, type MeetingRepository,
} from "./meetings";
import type { Member } from "./tasks";
import "./tasks.css";
import "./meetings.css";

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

function AttendanceChoices({ meetingId, current, saving, onReply }: {
  meetingId: string; current: Attendance; saving: boolean; onReply: (answer: Attendance) => Promise<void>;
}) {
  const [state, setState] = useState<"saved" | "failed">();
  const scopeId = `attendance-scope-${meetingId}`;
  async function choose(answer: Attendance) {
    if (saving || answer === current) return;
    setState(undefined);
    try {
      await onReply(answer);
      setState("saved");
    } catch {
      setState("failed");
    }
  }

  return <details className="meeting-attendance">
    <summary>{current === null ? "出欠を回答" : "出欠を変更"}</summary>
    <small id={scopeId}>選ぶとチーム全員に出欠だけを共有します。通知は送らず、外部カレンダーや担当も変わりません。</small>
    <fieldset className="task-choices" aria-label="自分の出欠" aria-describedby={scopeId} disabled={saving}>
      {attendanceOptions.map(answer => <button key={answer} type="button" aria-pressed={answer === current}
        onClick={() => void choose(answer)}>{attendanceLabels[answer]}</button>)}
      {current !== null && <button type="button" onClick={() => void choose(null)}>未回答に戻す</button>}
    </fieldset>
    {state === "failed" ? <small role="alert">出欠を保存できませんでした。もう一度お試しください。</small>
      : <small role="status">{saving ? "出欠を保存中" : state === "saved" &&
        (current === null ? "未回答に戻しました。" : `${attendanceLabels[current]}で回答しました。`)}</small>}
  </details>;
}

function MeetingCard({ meeting, members, day, userId, readOnly, edit, saving, onReply }: {
  meeting: Meeting; members: Member[]; day: string; userId: string; readOnly?: boolean; edit?: () => void;
  saving: boolean; onReply: (answer: Attendance) => Promise<void>;
}) {
  const navigate = useNavigate();
  const people = members.filter(member => meeting.participantIds.includes(member.id));
  const ended = Date.parse(meeting.endAt) <= Date.now();
  const current = meeting.attendance?.get(userId);
  return <article className="meeting-card" aria-labelledby={`meeting-${meeting.id}`}>
    <div className="task-spread">
      <time dateTime={meeting.startAt}>{timeRange(meeting, day)}</time>
      {meeting.meetingUrl
        ? <a className="meeting-link" href={meeting.meetingUrl} rel="noopener noreferrer" target="_blank"><Video aria-hidden="true" />会議リンクあり</a>
        : <span className="meeting-link">会議リンクなし</span>}
    </div>
    <h3 id={`meeting-${meeting.id}`}>{meeting.title}</h3>
    <small className="meeting-people">{people.length ? people.map((member, index) => {
      const answer = meeting.attendance?.get(member.id);
      return <span key={member.id}>{member.name}{answer !== undefined && `・${answer === null ? "未回答" : attendanceLabels[answer]}`}
        {index < people.length - 1 && "、"}</span>;
    }) : "参加者なし"}</small>
    {!ended && !readOnly && current !== undefined && meeting.participantIds.includes(userId) &&
      <AttendanceChoices meetingId={meeting.id} current={current} saving={saving} onReply={onReply} />}
    <footer className="task-actions">
      {ended && <small>終了</small>}
      {edit && <button onClick={edit}><Pencil aria-hidden="true" />編集</button>}
      {!ended && !readOnly && <button className="muripo" title="辞退・日程変更・非同期参加の連絡を作る"
        onClick={() => void navigate(muripoPath(meeting.groupId, meeting.id))}><MessageCircle aria-hidden="true" />無理ぽ</button>}
    </footer>
  </article>;
}

export function MeetingsPage({ groupId, userId, teamName, googleLogin, readOnly, repository = meetingRepository }: Props) {
  const [data, setData] = useState<MeetingData | null>();
  const [editing, setEditing] = useState<Meeting | "new" | null>(null);
  const [importing, setImporting] = useState(() => Boolean(googleLogin && !readOnly && returningToMeetings(groupId)));
  const [authorizing, setAuthorizing] = useState(false);
  const [pageError, setPageError] = useState("");
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const [request, setRequest] = useState({ tick: 0, offset: 0 });
  const loads = useRef(0);
  const [more, setMore] = useState<"loading" | "failed">();
  const tick = useDayRefresh(!editing && !importing, now => nextMeetingRefresh(now, data?.meetings ?? []), { onFocus: true });
  const reload = () => setRequest({ tick, offset: 0 });
  useEffect(() => {
    let active = true;
    loads.current++;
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

  async function reply(meeting: Meeting, answer: Attendance) {
    const previous = meeting.attendance?.get(userId);
    if (readOnly || previous === undefined || saving.has(meeting.id)) return;
    setSaving(current => new Set(current).add(meeting.id));
    const load = loads.current;
    setPageError("");
    try {
      await repository.setAttendance(groupId, meeting.id, userId, answer, previous);
    } catch (error) {
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
        setPageError("出欠を保存できませんでした。最新の回答と参加者を確認してください。");
        reload();
      }
      throw error;
    } finally {
      setSaving(current => {
        const next = new Set(current);
        next.delete(meeting.id);
        return next;
      });
    }
    if (load !== loads.current) {
      reload();
      return;
    }
    setData(previous => previous && { ...previous, meetings: previous.meetings.map(row => row === meeting
      ? { ...row, attendance: new Map(row.attendance).set(userId, answer) } : row) });
  }

  async function authorize() {
    if (authorizing) return;
    setAuthorizing(true);
    setPageError("");
    try {
      window.location.assign(await calendarSignIn(groupId, userId));
    } catch {
      setPageError("Google カレンダーに接続できませんでした。");
    } finally {
      setAuthorizing(false);
    }
  }

  const title = <h1><CalendarDays aria-hidden="true" />会議</h1>;
  if (!data) return <main className="content task-page">{title}{data === null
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
    <header className="task-spread">{title}{days.size > 0 && register}</header>
    {!days.size && <div className="meeting-empty">{readOnly ? <small>会議はありません</small> : register}</div>}
    {pageError && <p role="alert">{pageError}</p>}
    {!readOnly && !importing && <DeclineSuggestions key={`${groupId}:${userId}`} groupId={groupId} userId={userId} data={data} />}
    {googleLogin && !readOnly && importing && <CalendarImport groupId={groupId} userId={userId} teamName={teamName}
      repository={repository} onClose={changed => {
        forgetCalendarCallback(groupId);
        setImporting(false);
        if (changed) reload();
      }} />}
    {days.size > 0 && <div className="meeting-days">
      {Array.from(days, ([day, meetings]) => <section key={day} aria-labelledby={`day-${day}`}>
        <header className="meeting-day">
          <h2 id={`day-${day}`}>{day === today && "今日・"}{dateLabel(day)}</h2><small>{meetings.length}件</small>
        </header>
        <div className="meeting-grid">
          {meetings.map(meeting => <MeetingCard key={meeting.id} meeting={meeting} members={members} day={day} userId={userId}
            readOnly={readOnly} saving={saving.has(meeting.id)} onReply={answer => reply(meeting, answer)}
            edit={!readOnly && (owner || meeting.createdBy === userId) ? () => setEditing(meeting) : undefined} />)}
        </div>
      </section>)}
    </div>}
    {data.hasMore && <div className="task-actions">
      {more === "failed" && <small role="alert">続きを読み込めませんでした。</small>}
      <button disabled={more === "loading"} onClick={() => setRequest({ tick, offset: data.meetings.length })}>
        {more === "failed" ? "再試行" : "さらに表示"}</button>
    </div>}
    {!readOnly && editing && <MeetingEditor groupId={groupId} members={members} meeting={editing === "new" ? undefined : editing}
      repository={repository} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
  </main>;
}
