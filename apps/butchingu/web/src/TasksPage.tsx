import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarRange, Check, Circle, CircleDot, Columns3, Plus, SquareCheck } from "lucide-react";
import { ApiRequestError } from "./api";
import { listMyTasks, toLocalDate, type ListMyTasks, type MyTask } from "./myTasks";
import { assignees, canDistribute, memberInitial, statusLabels, taskRepository, typeColor, type Member, type Task, type TaskData, type TaskRepository, type TaskType } from "./tasks";
import { MyTaskAdd, type MyTaskAddServices } from "./MyTaskAdd";
import { TaskDistribution } from "./TaskDistribution";
import { TaskEditor } from "./TaskEditor";
import { Timeline } from "./Timeline";
import "./tasks.css";
import { PageHeader } from "./PageHeader";

const states = ["todo", "doing", "done"] as const;
const stateIcons = { todo: Circle, doing: CircleDot, done: Check };

function Choices({ label, children }: { label: string; children: ReactNode }) {
  return <div className="task-choices" role="group" aria-label={label}>{children}</div>;
}

function TaskCard({ task, type, members, showStatus, onOpen }: {
  task: Task; type?: TaskType; members: Member[]; showStatus: boolean; onOpen: (task: Task) => void;
}) {
  const people = members.filter(member => assignees(task).includes(member.id));
  return <button className="task-card" onClick={() => onOpen(task)}>
    <span className="task-spread"><small><i style={{ backgroundColor: typeColor(type) }} />{type?.name}</small>
      {task.dueAt && <time dateTime={task.dueAt} aria-label={`期限 ${task.dueAt}`}>{task.dueAt.slice(5).replace("-", "/")}</time>}</span>
    <strong>{task.title}</strong>{showStatus && <small>{statusLabels[task.status]}</small>}
    <span className="task-people">{people.length ? people.map(member =>
      <span className="task-initial" role="img" title={member.name} aria-label={member.name} key={member.id}>{memberInitial(member.name)}</span>)
      : <><span className="task-initial unassigned" />担当なし</>}</span>
  </button>;
}

type ShareTask = (fmTaskId: string, groupTaskId?: string) => Promise<void>;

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

function MyFelsmataTasks({ load, taskLinks, onShare, add }: {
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
    <header className="task-spread"><h2 id="my-felsmata-tasks">FELSMATA のタスク</h2><small>FELSMATA の未完了のタスクです。グループに出すと、題名つきでチームに見えます。</small></header>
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

type Props = {
  groupId: string; userId: string; readOnly?: boolean; repository?: TaskRepository; myTasks?: ListMyTasks; taskAdd?: MyTaskAddServices;
};
export function TasksPage({ groupId, userId, readOnly, repository = taskRepository, myTasks = listMyTasks, taskAdd = {} }: Props) {
  const [data, setData] = useState<TaskData | null>();
  const loads = useRef({ started: 0, applied: 0 });
  const [kind, setKind] = useState<Task["kind"]>("team");
  const [timeline, setTimeline] = useState(false);
  const [typeId, setTypeId] = useState("");
  const [who, setWho] = useState("");
  const [state, setState] = useState<Task["status"]>();
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  const [distribution, setDistribution] = useState<Pick<TaskData, "tasks" | "members">>();
  const refresh = useCallback(async () => {
    const request = ++loads.current.started;
    try {
      const result = await repository.load(groupId);
      if (request > loads.current.applied) {
        loads.current.applied = request;
        setData(result.members.some(member => member.id === userId) ? result : null);
      }
      return result;
    } catch (error) {
      if (request > loads.current.applied) throw error;
    }
  }, [groupId, repository, userId]);
  const reload = useCallback(() => {
    setData(undefined);
    void refresh().catch(() => setData(null));
  }, [refresh]);
  useEffect(() => {
    reload();
    return () => { loads.current.applied = loads.current.started; };
  }, [reload]);
  const toggleShare: ShareTask = async (fmTaskId, groupTaskId) => {
    if (groupTaskId) await repository.unshare(groupId, groupTaskId);
    else await repository.share(groupId, fmTaskId);
    const data = await refresh();
    if (data && data.taskLinks.has(fmTaskId) !== (groupTaskId === undefined)) {
      throw new Error("グループの一覧に共有操作が反映されていません");
    }
  };

  const offerDistribution = kind === "team" && !readOnly && data?.tasks.some(task => canDistribute(task, groupId));
  const members = data?.members.map(member => member.id === userId ? { ...member, name: member.name + "（あなた）" } : member) ?? [];
  const header = <PageHeader title="タスク" Icon={SquareCheck}>
    {data && !readOnly && <div className="task-actions">
      {offerDistribution && <button aria-haspopup="dialog" onClick={() => setDistribution({ tasks: data.tasks, members })}>配分を提案</button>}
      <button className="primary" onClick={() => setEditing("new")}><Plus />タスクを追加</button>
    </div>}</PageHeader>;
  if (!data) return <main className="content task-page">{header}{data === null
    ? <div role="alert">タスクを読み込めませんでした。<button onClick={reload}>再試行</button></div>
    : <p role="status">タスクを読み込み中</p>}</main>;

  const { tasks, types } = data;
  const noTeamTasks = kind === "team" && !tasks.some(task => task.groupId === groupId && task.kind === "team");
  const matching = tasks.filter(task => {
    if (task.groupId !== groupId || task.kind !== kind || (typeId && task.typeId !== typeId)) return false;
    if (kind === "personal" && !members.some(member => member.id === task.createdBy)) return false;
    const ids = assignees(task);
    return !who || (who === "none" ? !ids.length : ids.includes(who));
  });
  const visible = matching.filter(task => !state || task.status === state);
  const others = visible.filter(task => kind === "personal" && task.createdBy !== userId);
  const rows = kind === "team" ? members : members.filter(member => member.id === userId || others.some(task => task.createdBy === member.id))
    .sort((a, b) => Number(b.id === userId) - Number(a.id === userId));
  const card = (task: Task) => <TaskCard key={task.id} task={task} type={types.find(type => type.id === task.typeId)} members={members}
    showStatus={task.kind === "personal" && task.createdBy !== userId} onOpen={setEditing} />;

  return <main className="content task-page">{header}
    <div className="task-spread toolbar">
      <Choices label="区分">{(["team", "personal"] as const).map(value =>
        <button key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === "team" ? "チーム" : "個人"}</button>)}</Choices>
      <Choices label="表示">
        <button aria-pressed={!timeline} onClick={() => setTimeline(false)}><Columns3 />ボード</button>
        <button aria-pressed={timeline} onClick={() => setTimeline(true)}><CalendarRange />タイムライン</button>
      </Choices>
    </div>
    {kind === "personal" && <MyFelsmataTasks load={myTasks} taskLinks={data.taskLinks}
      onShare={readOnly ? undefined : toggleShare} add={readOnly ? undefined : taskAdd} />}
    {noTeamTasks ? <section className="other-tasks" aria-labelledby="no-team-tasks">
      <h2 id="no-team-tasks">チームのタスクはまだありません</h2>
      {!readOnly && <>
        <p className="page-note">「タスクを追加」で作るか、FELSMATA のタスクをチームに出します。</p>
        <div className="task-actions"><button onClick={() => setKind("personal")}>FELSMATA のタスクから選ぶ</button></div>
      </>}
    </section> : <><div className="task-filters">
      <Choices label="種類"><button aria-pressed={!typeId} onClick={() => setTypeId("")}>すべて</button>
        {types.map(type => <button key={type.id} aria-pressed={typeId === type.id} onClick={() => setTypeId(type.id)}>
          <i style={{ backgroundColor: typeColor(type) }} />{type.name}</button>)}</Choices>
      <Choices label="状態">{states.map(status => {
        const Icon = stateIcons[status];
        return <button key={status} aria-pressed={state === status} onClick={() => setState(state === status ? undefined : status)}>
          <Icon />{statusLabels[status]} {matching.filter(task => task.status === status).length}</button>;
      })}</Choices>
      <select aria-label="担当" value={who} onChange={event => setWho(event.target.value)}>
        <option value="">全員</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        <option value="none">担当なし</option>
      </select>
      {/* TODO(Q1): 担当の段階の表示は共有範囲の決定後に扱う。 */}
    </div>
    {timeline ? <Timeline tasks={visible} members={rows} types={types} kind={kind} onOpen={setEditing} /> : <>
      <div className="task-board">{states.map(status => {
        const column = visible.filter(task => task.status === status && (kind === "team" || task.createdBy === userId));
        return <section key={status}><header className="task-spread"><h2>{statusLabels[status]}</h2><small>{column.length} 件</small></header>
          {column.map(card)}{!column.length && <small>タスクはありません</small>}</section>;
      })}</div>
      {others.length > 0 && <section className="other-tasks"><h2>ほかのメンバーの個人タスク</h2>{others.map(card)}</section>}
    </>}</>}
    {distribution && offerDistribution && <TaskDistribution groupId={groupId} userId={userId} {...distribution}
      repository={repository} onClose={refresh => { setDistribution(undefined); if (refresh) reload(); }} />}
    {editing && <TaskEditor task={editing === "new" ? undefined : editing} kind={kind} groupId={groupId} userId={userId} readOnly={readOnly}
      members={members} types={types} repository={repository} onClose={() => setEditing(null)}
      onSaved={savedKind => { setEditing(null); setKind(savedKind); reload(); }} />}
  </main>;
}
