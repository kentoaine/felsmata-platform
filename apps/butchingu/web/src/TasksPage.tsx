import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, ChartGantt, Check, Circle, CircleDot, Columns3, List, Plus, RefreshCw, SquareCheck } from "lucide-react";
import { ApiRequestError } from "./api";
import { useDayRefresh } from "./dayRefresh";
import { listCalendarMeetings, type ListCalendarMeetings } from "./meetings";
import { listMyTasks, toLocalDate, type ListMyTasks, type MyTask } from "./myTasks";
import { assignees, canDistribute, memberInitial, statusLabels, taskRepository, typeColor,
  type Member, type RequestReply, type Task, type TaskData, type TaskDates, type TaskRepository, type TaskRequest, type TaskType } from "./tasks";
import { MyTaskAdd, type MyTaskAddServices } from "./MyTaskAdd";
import { TaskDistribution } from "./TaskDistribution";
import { TaskEditor } from "./TaskEditor";
import { TaskRequests } from "./TaskRequests";
import { TaskCalendar, TaskList } from "./TaskViews";
import { Timeline } from "./Timeline";
import type { TimelinePeriod } from "./timelineLayout";
import "./tasks.css";

const states = ["todo", "doing", "done"] as const;
const views = [
  { id: "board", name: "ボード", Icon: Columns3 },
  { id: "list", name: "リスト", Icon: List },
  { id: "gantt", name: "ガントチャート", Icon: ChartGantt },
  { id: "calendar", name: "カレンダー", Icon: CalendarDays },
] as const;
const replyFilters = [
  { id: "incoming", name: "自分の返答待ち" },
  { id: "outgoing", name: "相手の返答待ち" },
] as const;
const stateIcons = { todo: Circle, doing: CircleDot, done: Check };
const replyLabels = { accepted: "引き受けました。", declined: "今回は見送りました。", withdrawn: "依頼を撤回しました。" };
type RequestNotice = { role: "status" | "alert"; text: string };

function Choices({ label, children }: { label: string; children: ReactNode }) {
  return <div className="task-choices" role="group" aria-label={label}>{children}</div>;
}

function TaskCard({ task, type, members, showStatus, waiting, onOpen }: {
  task: Task; type?: TaskType; members: Member[]; showStatus: boolean; waiting: boolean; onOpen: (task: Task) => void;
}) {
  const people = members.filter(member => assignees(task).includes(member.id));
  return <button className="task-card" onClick={() => onOpen(task)}>
    <span className="task-spread"><small><i style={{ backgroundColor: typeColor(type) }} />{type?.name}</small>
      {task.dueAt && <time dateTime={task.dueAt} aria-label={`期限 ${task.dueAt}`}>{task.dueAt.slice(5).replace("-", "/")}</time>}</span>
    <strong>{task.title}</strong>{showStatus && <small>{statusLabels[task.status]}</small>}
    <span className="task-people">{people.length ? people.map(member =>
      <span className="task-initial" role="img" title={member.name} aria-label={member.name} key={member.id}>{memberInitial(member.name)}</span>)
      : <><span className="task-initial unassigned" />{waiting ? "担当なし・返答待ち" : "担当なし"}</>}</span>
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

type Props = {
  groupId: string; userId: string; readOnly?: boolean; repository?: TaskRepository; myTasks?: ListMyTasks; taskAdd?: MyTaskAddServices;
  listMeetings?: ListCalendarMeetings;
};
export function TasksPage({ groupId, userId, readOnly, repository = taskRepository, myTasks = listMyTasks, taskAdd = {},
  listMeetings = listCalendarMeetings }: Props) {
  const [data, setData] = useState<TaskData | null>();
  const loads = useRef({ started: 0, applied: 0, scope: 0 });
  const [kind, setKind] = useState<Task["kind"]>("team");
  const [view, setView] = useState<typeof views[number]["id"]>("board");
  const [month, setMonth] = useState<Date>();
  const [period, setPeriod] = useState<TimelinePeriod>({ scale: "day", weekOffset: 0 });
  const [replyFilter, setReplyFilter] = useState<typeof replyFilters[number]["id"]>();
  const [typeId, setTypeId] = useState("");
  const typeSelect = useRef<HTMLSelectElement>(null);
  const [who, setWho] = useState("");
  const [state, setState] = useState<Task["status"]>();
  const [editing, setEditing] = useState<{ task: Task; dates?: TaskDates } | "new" | null>(null);
  const [distribution, setDistribution] = useState<Pick<TaskData, "tasks" | "members">>();
  const [replying, setReplying] = useState(false);
  const [notice, setNotice] = useState<RequestNotice>();
  const tick = useDayRefresh(kind === "team" && !editing && !distribution && !replying, undefined, { onFocus: true });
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
    setReplying(false);
    setDistribution(undefined);
    setNotice(undefined);
    reload();
    return () => {
      loads.current.applied = loads.current.started;
      loads.current.scope++;
    };
  }, [reload]);
  useEffect(() => {
    if (tick === 0) return;
    setNotice(undefined);
    void refresh().catch(() => setData(null));
  }, [tick, refresh]);
  const toggleShare: ShareTask = async (fmTaskId, groupTaskId) => {
    if (groupTaskId) await repository.unshare(groupId, groupTaskId);
    else await repository.share(groupId, fmTaskId);
    const data = await refresh();
    if (data && data.taskLinks.has(fmTaskId) !== (groupTaskId === undefined)) {
      throw new Error("グループの一覧に共有操作が反映されていません");
    }
  };
  async function reply(request: TaskRequest, status: RequestReply) {
    if (readOnly || replying || data?.requests?.get(request.taskId)?.id !== request.id) return;
    const scope = loads.current.scope;
    let result: RequestNotice;
    setReplying(true);
    setNotice(undefined);
    try {
      await repository.resolveRequest(groupId, request, status);
      result = { role: "status", text: replyLabels[status] };
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.status : undefined;
      const text = code === 409 ? "依頼かタスクが変わったため、更新できませんでした。"
        : code === 401 || code === 403 ? "依頼を更新できません。ログイン状態とチームの参加権限を確認してください。"
          : "依頼の更新を確認できませんでした。一覧で状況を確認してください。";
      result = { role: "alert", text };
    }
    if (loads.current.scope !== scope) return;
    await refresh().catch(() => setData(null));
    if (loads.current.scope !== scope) return;
    setNotice(result);
    setReplying(false);
  }

  const unassigned = kind === "team" && !readOnly ? data?.tasks.filter(task => canDistribute(task, groupId)) ?? [] : [];
  const available = unassigned.filter(task => !data?.requests?.has(task.id));
  const waiting = unassigned.length - available.length;
  const members = data?.members.map(member => member.id === userId ? { ...member, name: member.name + "（あなた）" } : member) ?? [];
  const addTask = () => setEditing("new");
  const header = <header className="task-spread task-heading"><h1><SquareCheck aria-hidden="true" />タスク</h1>
    {data && !readOnly && <div className="task-actions">
      {kind === "team" && <button title="依頼を更新" aria-label="依頼を更新" disabled={replying}
        onClick={() => { setNotice(undefined); reload(); }}><RefreshCw aria-hidden="true" /></button>}
      {unassigned.length > 0 && <>
        <small id="unassigned-count">{waiting === 0 ? `チーム全体の未割当 ${available.length}件`
          : `${available.length ? `未依頼 ${available.length}件・` : ""}返答待ち ${waiting}件`}</small>
        {available.length > 0 && <button aria-haspopup="dialog" aria-describedby="unassigned-count" disabled={replying}
          onClick={() => { setNotice(undefined); setDistribution({ tasks: available, members }); }}>配分を提案</button>}
      </>}
      <button className={distribution || editing ? undefined : "primary"} onClick={addTask}><Plus />タスクを追加</button>
    </div>}</header>;
  const feedback = kind === "team" && notice && <small role={notice.role}>{notice.text}</small>;
  if (!data) return <main className="content task-page">{header}{feedback}{data === null
    ? <div role="alert">タスクを読み込めませんでした。<button onClick={reload}>再試行</button></div>
    : <p role="status">タスクを読み込み中</p>}</main>;

  const { tasks, types } = data;
  const memberIds = new Set(members.map(member => member.id));
  const replies = { incoming: new Set<string>(), outgoing: new Set<string>() };
  for (const task of unassigned) {
    const request = data.requests?.get(task.id);
    if (!request || !memberIds.has(request.requestedBy) || !memberIds.has(request.userId)) continue;
    if (request.userId === userId) replies.incoming.add(task.id);
    else if (request.requestedBy === userId) replies.outgoing.add(task.id);
  }
  const activeReply = replyFilter && replies[replyFilter].size ? replyFilter : undefined;
  const activeType = types.some(type => type.id === typeId) ? typeId : "";
  const activeMember = who === "none" || memberIds.has(who) ? who : "";
  const matching = tasks.filter(task => {
    if (task.groupId !== groupId || task.kind !== kind || (activeType && task.typeId !== activeType)) return false;
    if (kind === "personal" && !memberIds.has(task.createdBy)) return false;
    if (activeReply && !replies[activeReply].has(task.id)) return false;
    const ids = assignees(task);
    return !activeMember || (activeMember === "none" ? !ids.length : ids.includes(activeMember));
  });
  const visible = matching.filter(task => !state || task.status === state);
  const others = visible.filter(task => kind === "personal" && task.createdBy !== userId);
  const rows = kind === "team" ? members : members.filter(member => member.id === userId || others.some(task => task.createdBy === member.id))
    .sort((a, b) => Number(b.id === userId) - Number(a.id === userId));
  const isWaiting = (task: Task) => canDistribute(task, groupId) && Boolean(data.requests?.has(task.id));
  const onOpen = (task: Task, dates?: TaskDates) => setEditing({ task, dates });
  const viewProps = { tasks: visible, members: rows, types, onOpen };
  const card = (task: Task) => <TaskCard key={task.id} task={task} type={types.find(type => type.id === task.typeId)} members={members}
    waiting={isWaiting(task)}
    showStatus={task.kind === "personal" && task.createdBy !== userId} onOpen={onOpen} />;

  return <main className="content task-page">{header}
    <div className="task-spread task-toolbar">
      <Choices label="区分">{(["team", "personal"] as const).map(value =>
        <button key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === "team" ? "チーム" : "個人"}</button>)}</Choices>
      <Choices label="表示">{views.map(({ id, name, Icon }, index) =>
        <button key={id} aria-pressed={view === id} onClick={() => setView(id)} onKeyDown={event => {
          if (event.altKey || event.metaKey || event.ctrlKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
          event.preventDefault();
          const step = event.key === "ArrowLeft" ? -1 : 1;
          const next = event.currentTarget.parentElement?.querySelectorAll("button")[(index + step + views.length) % views.length];
          next?.focus();
          next?.click();
        }}><Icon aria-hidden="true" />{name}</button>
      )}</Choices>
    </div>
    {feedback}
    {unassigned.length > 0 && (data.requests
      ? <TaskRequests tasks={unassigned} requests={data.requests} userId={userId} members={members} types={types} busy={replying}
        onReply={(request, status) => void reply(request, status)} />
      : <div className="task-spread task-actions"><small>今は依頼の状況を確認できません。</small>
        <button onClick={reload}>依頼を読み直す</button></div>)}
    <div className="task-filters" role="group" aria-label="タスクの絞り込み">
      <select ref={typeSelect} aria-label="種類で絞り込む" value={activeType} onChange={event => setTypeId(event.target.value)}>
        <option value="">すべての種類</option>{types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
      </select>
      <select aria-label="担当" value={activeMember} onChange={event => setWho(event.target.value)}>
        <option value="">全員</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        <option value="none">担当なし</option>
      </select>
      <select aria-label="状態で絞り込む" value={state ?? ""} onChange={event => setState(states.find(item => item === event.target.value))}>
        <option value="">すべての状態</option>{states.map(status => <option key={status} value={status}>
          {statusLabels[status]} {matching.filter(task => task.status === status).length}
        </option>)}
      </select>
      {(replies.incoming.size > 0 || replies.outgoing.size > 0) && <Choices label="依頼">
        {replyFilters.map(({ id, name }) => replies[id].size > 0 && <button key={id} aria-pressed={activeReply === id}
          onClick={() => setReplyFilter(activeReply === id ? undefined : id)}>{name} {replies[id].size}</button>)}
      </Choices>}
      {(activeType || activeMember || state || activeReply) && <button className="task-reset" onClick={() => {
        setTypeId(""); setWho(""); setState(undefined); setReplyFilter(undefined);
        typeSelect.current?.focus();
      }}>絞り込みを解除</button>}
    </div>
    {view === "list" && <TaskList {...viewProps} isWaiting={isWaiting} />}
    {view === "gantt" && <Timeline {...viewProps} kind={kind} period={period} onPeriodChange={setPeriod} onAdd={addTask}
      editor={readOnly ? undefined : members.find(member => member.id === userId)} />}
    {view === "calendar" && <TaskCalendar {...viewProps} month={month} onMonthChange={setMonth}
      groupId={kind === "team" ? groupId : undefined} listMeetings={listMeetings} tick={tick} />}
    {view === "board" && <>
      <div className="task-board">{states.map(status => {
        const column = visible.filter(task => task.status === status && (kind === "team" || task.createdBy === userId));
        const Icon = stateIcons[status];
        return <section key={status}><header className="task-spread"><h2 data-state={status}>
          <Icon aria-hidden="true" />{statusLabels[status]}</h2><small>{column.length} 件</small></header>
          {column.map(card)}{!column.length && <small>タスクはありません</small>}</section>;
      })}</div>
      {others.length > 0 && <section className="other-tasks"><h2>ほかのメンバーの個人タスク</h2>{others.map(card)}</section>}
    </>}
    {kind === "personal" && <MyFelsmataTasks load={myTasks} taskLinks={data.taskLinks} onShare={readOnly ? undefined : toggleShare} add={readOnly ? undefined : taskAdd} />}
    {distribution && available.length > 0 && <TaskDistribution groupId={groupId} userId={userId} {...distribution}
      repository={repository} canRequest={Boolean(data.requests)} onClose={({ refresh, requested, unconfirmed }) => {
        setDistribution(undefined);
        const sent = requested ? `${requested}件を依頼しました。` : "";
        if (unconfirmed) setNotice({ role: "alert", text: `${sent}${unconfirmed}件の依頼は確認できませんでした。` });
        else if (requested) setNotice({ role: "status", text: `${sent}引き受けるまでは担当なしです。` });
        if (refresh) reload();
      }} />}
    {editing && <TaskEditor {...(editing === "new" ? {} : editing)} kind={kind} groupId={groupId} userId={userId} readOnly={readOnly}
      pendingRequest={editing !== "new" && data.requests?.has(editing.task.id)}
      members={members} types={types} repository={repository} onClose={() => setEditing(null)}
      onSaved={savedKind => { setEditing(null); setKind(savedKind); reload(); }} />}
  </main>;
}
