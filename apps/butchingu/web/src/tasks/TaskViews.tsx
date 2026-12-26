import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { meetingDate, timeRange, type CalendarMeeting, type ListCalendarMeetings } from "../meetings/meetings";
import type { Member } from "../teams/members";
import { assignees, statusLabels, typeColor, type Task, type TaskType } from "./tasks";

interface Props {
  tasks: readonly Task[];
  types: readonly TaskType[];
  onOpen: (task: Task) => void;
}

const taskDay = (task: Task) => task.dueAt ?? task.startAt;

export function TaskList({ tasks, types, members, isWaiting, onOpen }: Props & {
  members: readonly Member[]; isWaiting: (task: Task) => boolean;
}) {
  if (!tasks.length) return <small>タスクはありません</small>;
  const ordered = [...tasks].sort((a, b) => {
    const left = taskDay(a), right = taskDay(b);
    return left && right ? left.localeCompare(right) : Number(!left) - Number(!right);
  });
  return <div className="task-list">
    <div aria-hidden="true"><span>タスク</span><span>種類</span><span>状態</span><span>担当</span><span>期限</span></div>
    <ul aria-label="タスク一覧">{ordered.map(task => {
      const type = types.find(item => item.id === task.typeId);
      const ids = assignees(task);
      const names = members.filter(member => ids.includes(member.id)).map(member => member.name);
      const day = taskDay(task);
      return <li key={task.id}><button onClick={() => onOpen(task)}>
        <strong>{task.title}</strong>
        <span><i style={{ backgroundColor: typeColor(type) }} />{type?.name}</span>
        <span>{statusLabels[task.status]}</span>
        <span>{names.join("、") || (isWaiting(task) ? "担当なし・返答待ち" : "担当なし")}</span>
        {day ? <time dateTime={day} aria-label={`${task.dueAt ? "期限" : "開始"} ${day}`}>{!task.dueAt && "開始 "}{day}</time> : <span>期限なし</span>}
      </button></li>;
    })}</ul>
  </div>;
}

const weekdays = ["日", "月", "火", "水", "木", "金", "土"];

function CalendarDay({ date, weekday, today, tasks, meetings, types, onOpen }: Props & {
  date: string; weekday: number; today: boolean; meetings: CalendarMeeting[];
}) {
  const [expanded, setExpanded] = useState(false);
  function renderTask(task: Task) {
    const type = types.find(item => item.id === task.typeId);
    const label = task.dueAt === date ? "期限" : task.startAt === date ? "開始" : "期間中";
    return <button key={task.id} className="task-event" style={{ borderInlineStartColor: typeColor(type) }}
      data-done={task.status === "done"} title={task.title} aria-label={`${task.title}、${label} ${date}、${statusLabels[task.status]}`}
      onClick={() => onOpen(task)}><small>{label}</small>{task.title}</button>;
  }
  function renderMeeting(meeting: CalendarMeeting) {
    return <div className="task-meeting" key={meeting.id}>
      <small>会議 {timeRange(meeting, date)}</small><span>{meeting.title}</span>
    </div>;
  }
  const taskLimit = meetings.length ? 1 : 2;
  const meetingLimit = tasks.length ? 1 : 2;
  const count = tasks.length + meetings.length;
  return <div className="task-calendar-day" role="group" aria-label={date} data-empty={!count}>
    <time dateTime={date} aria-current={today ? "date" : undefined}>{Number(date.slice(-2))}<span>（{weekdays[weekday]}）</span></time>
    {tasks.slice(0, taskLimit).map(renderTask)}
    {meetings.slice(0, meetingLimit).map(renderMeeting)}
    {count > 2 && <button className="task-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "折りたたむ" : `ほか${count - 2}件`}
    </button>}
    {expanded && tasks.slice(taskLimit).map(renderTask)}
    {expanded && meetings.slice(meetingLimit).map(renderMeeting)}
  </div>;
}

export function TaskDateGroup({ label, tasks, onOpen }: Pick<Props, "tasks" | "onOpen"> & { label: string }) {
  if (!tasks.length) return null;
  return <section className="task-date-group">
    <h3>{label} {tasks.length}件</h3>
    <div className="task-actions">{tasks.map(task => <button key={task.id} onClick={() => onOpen(task)}>
      {task.title}
      {task.dueAt ? <time dateTime={task.dueAt}>期限 {task.dueAt}</time>
        : task.startAt && <time dateTime={task.startAt}>開始 {task.startAt}</time>}
    </button>)}</div>
  </section>;
}

export function TaskCalendar({ tasks, types, onOpen, month, onMonthChange, groupId, listMeetings, tick }: Props & {
  month?: Date; onMonthChange: (month?: Date) => void;
  groupId?: string; listMeetings: ListCalendarMeetings; tick: number;
}) {
  const now = new Date();
  const selected = month ?? now;
  const year = selected.getFullYear();
  const index = selected.getMonth();
  const first = new Date(year, index, 1);
  const last = new Date(year, index + 1, 0);
  const from = new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(year, index + 1, 1)).toISOString().slice(0, 10);
  const current = year === now.getFullYear() && index === now.getMonth();
  const [schedule, setSchedule] = useState<CalendarMeeting[] | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!groupId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setSchedule(undefined);
    void listMeetings(groupId, { from, to }, signal).then(result => {
      if (!signal.aborted) setSchedule(result);
    }, () => { if (!signal.aborted) setSchedule(null); });
    return () => controller.abort();
  }, [groupId, from, to, listMeetings, tick, revision]);

  const meetings = (schedule ?? []).filter(item => item.groupId === groupId).map(meeting => ({
    meeting, start: meetingDate(meeting.startAt), end: meetingDate(Date.parse(meeting.endAt) - 1),
  }));
  const undated = tasks.filter(task => !taskDay(task));
  const days = Array.from({ length: last.getDate() }, (_, i) => {
    const date = from.slice(0, 8) + String(i + 1).padStart(2, "0");
    const dayTasks = tasks.filter(task => task.startAt && task.dueAt
      ? task.startAt <= date && date <= task.dueAt : taskDay(task) === date);
    const dayMeetings = meetings.filter(item => item.start <= date && date <= item.end).map(item => item.meeting);
    return { date, tasks: dayTasks, meetings: dayMeetings };
  });
  return <section className="task-calendar" aria-label="月カレンダー">
    <header className="task-spread">
      <h2 aria-live="polite">{year}年{index + 1}月</h2>
      <div className="task-actions">
        <button aria-label="前の月" onClick={() => onMonthChange(new Date(year, index - 1, 1))}><ChevronLeft aria-hidden="true" /></button>
        <button onClick={() => onMonthChange()}>今月</button>
        <button aria-label="次の月" onClick={() => onMonthChange(new Date(year, index + 1, 1))}><ChevronRight aria-hidden="true" /></button>
      </div>
    </header>
    {groupId && (schedule === null
      ? <div role="alert">会議を読み込めませんでした。<button onClick={() => setRevision(value => value + 1)}>会議を再読み込み</button></div>
      : schedule === undefined ? <small role="status">会議を読み込み中</small> : <small>会議は日本時間で表示します。</small>)}
    {!days.some(day => day.tasks.length) && <small>この月に表示するタスクはありません</small>}
    <div className="task-month">
      {weekdays.map(name => <span key={name} aria-hidden="true">{name}</span>)}
      {Array.from({ length: first.getDay() }, (_, i) => <div key={i} aria-hidden="true" />)}
      {days.map((day, i) => <CalendarDay key={day.date} {...day} weekday={(first.getDay() + i) % 7} today={current && now.getDate() === i + 1}
        types={types} onOpen={onOpen} />)}
      {Array.from({ length: 6 - last.getDay() }, (_, i) => <div key={i} aria-hidden="true" />)}
    </div>
    <TaskDateGroup label="日付未設定" tasks={undated} onOpen={onOpen} />
  </section>;
}
