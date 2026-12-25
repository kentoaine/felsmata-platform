import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { assignees, statusLabels, typeColor, type Member, type Task, type TaskType } from "./tasks";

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
const previewCount = 2;

function CalendarDay({ date, weekday, today, tasks, types, onOpen }: Props & {
  date: string; weekday: number; today: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  function renderTask(task: Task) {
    const type = types.find(item => item.id === task.typeId);
    const label = task.dueAt ? "期限" : "開始";
    return <button key={task.id} className="task-event" style={{ borderInlineStartColor: typeColor(type) }}
      data-done={task.status === "done"} title={task.title} aria-label={`${task.title}、${label} ${date}、${statusLabels[task.status]}`}
      onClick={() => onOpen(task)}>{!task.dueAt && "開始 "}{task.title}</button>;
  }
  return <div className="task-calendar-day" role="group" aria-label={date} data-empty={!tasks.length}>
    <time dateTime={date} aria-current={today ? "date" : undefined}>{Number(date.slice(-2))}<span>（{weekdays[weekday]}）</span></time>
    {tasks.slice(0, previewCount).map(renderTask)}
    {tasks.length > previewCount && <button className="task-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "折りたたむ" : `ほか${tasks.length - previewCount}件`}
    </button>}
    {expanded && tasks.slice(previewCount).map(renderTask)}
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

export function TaskCalendar({ tasks, types, onOpen, month, onMonthChange }: Props & {
  month?: Date; onMonthChange: (month?: Date) => void;
}) {
  const now = new Date();
  const selected = month ?? now;
  const year = selected.getFullYear();
  const index = selected.getMonth();
  const first = new Date(year, index, 1);
  const last = new Date(year, index + 1, 0);
  const prefix = `${year}-${String(index + 1).padStart(2, "0")}-`;
  const current = year === now.getFullYear() && index === now.getMonth();
  const byDay = new Map<string, Task[]>();
  const undated: Task[] = [];
  for (const task of tasks) {
    const date = taskDay(task);
    if (!date) undated.push(task);
    else if (date.startsWith(prefix)) {
      const items = byDay.get(date) ?? [];
      items.push(task);
      byDay.set(date, items);
    }
  }
  return <section className="task-calendar" aria-label="月カレンダー">
    <header className="task-spread">
      <h2 aria-live="polite">{year}年{index + 1}月</h2>
      <div className="task-actions">
        <button aria-label="前の月" onClick={() => onMonthChange(new Date(year, index - 1, 1))}><ChevronLeft aria-hidden="true" /></button>
        <button onClick={() => onMonthChange()}>今月</button>
        <button aria-label="次の月" onClick={() => onMonthChange(new Date(year, index + 1, 1))}><ChevronRight aria-hidden="true" /></button>
      </div>
    </header>
    {!byDay.size && <small>この月に表示するタスクはありません</small>}
    <div className="task-month">
      {weekdays.map(name => <span key={name} aria-hidden="true">{name}</span>)}
      {Array.from({ length: first.getDay() }, (_, i) => <div key={i} aria-hidden="true" />)}
      {Array.from({ length: last.getDate() }, (_, i) => {
        const date = prefix + String(i + 1).padStart(2, "0");
        return <CalendarDay key={date} date={date} weekday={(first.getDay() + i) % 7} today={current && now.getDate() === i + 1}
          tasks={byDay.get(date) ?? []} types={types} onOpen={onOpen} />;
      })}
      {Array.from({ length: 6 - last.getDay() }, (_, i) => <div key={i} aria-hidden="true" />)}
    </div>
    <TaskDateGroup label="日付未設定" tasks={undated} onOpen={onOpen} />
  </section>;
}
