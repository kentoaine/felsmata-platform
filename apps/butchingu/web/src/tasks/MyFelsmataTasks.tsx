import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { ApiRequestError } from "../api";
import { MyTaskAdd, type MyTaskAddServices } from "./MyTaskAdd";
import { toLocalDate, type ListMyTasks, type MyTask } from "./myTasks";
import type { TaskData } from "./tasks";

export type ShareTask = (fmTaskId: string, groupTaskId?: string) => Promise<void>;

function MyTaskRow({ task, groupTaskId, onShare }: { task: MyTask; groupTaskId?: string; onShare?: ShareTask }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const due = task.dueAt && toLocalDate(task.dueAt);
  async function toggleShare() {
    if (!onShare || busy) return;
    setBusy(true);
    setError("");
    try {
      await onShare(task.id, groupTaskId);
    } catch (cause) {
      setError(cause instanceof ApiRequestError && cause.method === "POST" && cause.status === 409
        ? "このタスクは別のグループに出しているため、ここには出せません。"
        : "共有状況を更新できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }
  return <li aria-labelledby={`fm-task-${task.id}`}>
    <span className="task-spread"><small>未完了</small>
      {due && <time dateTime={due} aria-label={`期限 ${due}`}>{due.slice(5).replace("-", "/")}</time>}</span>
    <strong id={`fm-task-${task.id}`}>{task.title}</strong>
    {(groupTaskId || onShare) && <div className="task-actions">
      {groupTaskId && <small>グループに出しています</small>}
      {onShare && <button disabled={busy} onClick={() => void toggleShare()}>{groupTaskId ? "やめる" : "グループに出す"}</button>}
    </div>}
    {error && <small role="alert">{error}</small>}
  </li>;
}

export function MyFelsmataTasks({ load, taskLinks, onShare, add }: {
  load: ListMyTasks; taskLinks: TaskData["taskLinks"]; onShare?: ShareTask; add?: MyTaskAddServices;
}) {
  const [tasks, setTasks] = useState<MyTask[] | null>();
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    let active = true;
    void load().then(result => { if (active) setTasks(result); }, () => { if (active) setTasks(null); });
    return () => { active = false; };
  }, [load, revision]);
  function reload() {
    setTasks(undefined);
    setRevision(value => value + 1);
  }

  return <section className="my-felsmata-tasks" aria-labelledby="my-felsmata-tasks">
    <header className="task-spread"><h2 id="my-felsmata-tasks">FELSMATA のタスク</h2><small>グループに出したタスクは、題名つきでチームに見えます。</small></header>
    {add && (adding
      ? <MyTaskAdd {...add} onCreated={() => { setAdding(false); reload(); }} />
      : <div className="task-actions"><button onClick={() => setAdding(true)}><Plus />個人タスクを追加</button></div>)}
    {tasks === undefined ? <p role="status">FELSMATA のタスクを読み込み中</p>
      : tasks === null ? <div role="alert">FELSMATA のタスクを読み込めませんでした。<button onClick={reload}>再試行</button></div>
        : tasks.length ? <ul>{tasks.map(task =>
          <MyTaskRow key={task.id} task={task} groupTaskId={taskLinks.get(task.id)} onShare={onShare} />)}</ul>
          : <small>未完了のタスクはありません</small>}
  </section>;
}
