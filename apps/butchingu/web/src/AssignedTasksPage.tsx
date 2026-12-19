import { useEffect, useState } from "react";
import { Circle, CircleDot, ListTodo } from "lucide-react";
import { Link } from "react-router-dom";
import { listAssignedTasks, type AssignedTask, type ListAssignedTasks } from "./assignedTasks";
import { useDayRefresh } from "./dayRefresh";
import { meetingDate } from "./meetings";
import { PageHeader } from "./PageHeader";
import { statusLabels } from "./tasks";
import "./tasks.css";

const dayAfter = (days: number) => meetingDate(Date.now() + days * 86_400_000);
const shortDate = (day: string) => day.slice(5).replace("-", "/");

function DueBadge({ due, today }: { due: string | null; today: string }) {
  const label = !due ? "期限なし" : due < today ? "期限切れ" : due === today ? "今日" : shortDate(due);
  return <span className="assigned-due" data-soon={Boolean(due && due <= today)}>
    <strong>{label}</strong>{due && due < today && <small>{shortDate(due)}</small>}
  </span>;
}

export function AssignedTasksPage({ load = listAssignedTasks }: { load?: ListAssignedTasks }) {
  const [tasks, setTasks] = useState<AssignedTask[] | null>();
  const [attempt, setAttempt] = useState(0);
  const tick = useDayRefresh();
  useEffect(() => {
    let active = true;
    void load().then(rows => { if (active) setTasks(rows); }, () => { if (active) setTasks(null); });
    return () => { active = false; };
  }, [load, attempt, tick]);
  const header = <PageHeader title="自分の担当" Icon={ListTodo} />;
  if (tasks === undefined) return <main className="content task-page">{header}<p role="status">担当のタスクを読み込み中</p></main>;
  if (tasks === null) return <main className="content task-page">{header}
    <div role="alert">担当のタスクを読み込めませんでした。<button onClick={() => { setTasks(undefined); setAttempt(n => n + 1); }}>再試行</button></div>
  </main>;
  const today = meetingDate(Date.now()), week = dayAfter(7);
  const counts = [
    { label: "今日まで", count: tasks.filter(task => task.dueAt && task.dueAt <= today).length },
    { label: "7日以内", count: tasks.filter(task => task.dueAt && task.dueAt > today && task.dueAt <= week).length },
    { label: "期限なし・その先", count: tasks.filter(task => !task.dueAt || task.dueAt > week).length },
  ];
  return <main className="content task-page">{header}
    <ul className="assigned-counts" aria-label="期限ごとの件数">{counts.map(({ label, count }) =>
      <li key={label}><strong>{count}</strong><span>{label}</span></li>)}</ul>
    {tasks.length ? <ul className="assigned-list">{tasks.map(task => {
      const Icon = task.status === "doing" ? CircleDot : Circle;
      return <li key={task.id}><Link to={`/t/${encodeURIComponent(task.groupId)}/tasks`}>
        <DueBadge due={task.dueAt} today={today} />
        <span className="assigned-title"><strong>{task.title}</strong><small>{task.groupName}</small></span>
        <span className="assigned-status"><Icon aria-hidden="true" />{statusLabels[task.status]}</span>
      </Link></li>;
    })}</ul> : <p className="empty-state">担当のタスクはありません。</p>}
  </main>;
}
