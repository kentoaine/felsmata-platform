import { useEffect, useState } from "react";
import { ArrowLeft, Users } from "lucide-react";
import { Link } from "react-router-dom";
import {
  axisLabels, conditionRepository, levelLabels, stateLabels, type Band, type ConditionRepository, type MemberCondition,
} from "../conditions/conditions";
import { timeLabel } from "../day";
import { useDayRefresh } from "../dayRefresh";
import { MyTaskAdd, type MyTaskAddServices } from "../tasks/MyTaskAdd";
import { loadMyCondition as defaultLoadMyCondition, type LoadMyCondition, type MyCondition } from "../conditions/myCondition";
import { listMyTasks as defaultListMyTasks, toLocalDate, type ListMyTasks, type MyTask } from "../tasks/myTasks";
import { memberInitial, memberName } from "./members";
import { statusLabels, taskRepository, type Task, type TaskData, type TaskRepository } from "../tasks/tasks";
import type { Team } from "./teams";

type Loaded = { data: TaskData; condition?: MemberCondition; conditionFailed: boolean };
interface Props {
  team: Team; userId: string; memberId: string;
  conditions?: ConditionRepository; tasks?: TaskRepository; loadMyCondition?: LoadMyCondition; myTasks?: ListMyTasks;
  taskAdd?: MyTaskAddServices;
}

const bandLabel = (axis: keyof typeof axisLabels, band: Band | null) => band ? axisLabels[axis].bands[band] : "—";
const dueLabel = (due?: string | null) => due ? `期限 ${due.slice(5).replace("-", "/")}` : "期限なし";

function TodayShared({ condition }: { condition: MemberCondition }) {
  if (condition.state !== "shared") {
    return condition.state === "hidden" ? <p>このメンバーは共有していません。</p>
      : <p>{stateLabels.waiting}。前の日の段階は表示しません。</p>;
  }
  return <>
    <p><strong>{levelLabels[condition.level]}</strong></p>
    {condition.axes
      ? <ul>{(["sleep", "schedule"] as const).map(axis =>
        <li key={axis}>{axisLabels[axis].name} {bandLabel(axis, condition.axes?.[axis] ?? null)}</li>)}</ul>
      : <small>軸ごとの段階は共有されていません。</small>}
    <small>更新 <time dateTime={condition.updatedAt}>{timeLabel(condition.updatedAt)}</time></small>
  </>;
}

function OwnToday({ load, tick }: { load: LoadMyCondition; tick: number }) {
  const [today, setToday] = useState<MyCondition | null | "failed">();
  useEffect(() => {
    let active = true;
    void load().then(result => { if (active) setToday(result); }, () => { if (active) setToday("failed"); });
    return () => { active = false; };
  }, [load, tick]);
  if (today === undefined) return <p role="status">読み込み中</p>;
  if (today === "failed") return <p role="alert">今日の目安を読み込めませんでした。</p>;
  if (today === null) return <p>{stateLabels.waiting}</p>;
  return <>
    <p><strong>{levelLabels[today.level]}</strong>・{today.score}点</p>
    <small>点数はあなたの画面にだけ出ます。更新 <time dateTime={today.updatedAt}>{timeLabel(today.updatedAt)}</time></small>
  </>;
}

function OwnTasks({ load, add }: { load: ListMyTasks; add: MyTaskAddServices }) {
  const [tasks, setTasks] = useState<MyTask[] | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then(result => { if (active) setTasks(result); }, () => { if (active) setTasks(null); });
    return () => { active = false; };
  }, [load, revision]);
  return <section className="other-tasks" aria-labelledby="own-tasks"><h2 id="own-tasks">自分のタスク</h2>
    {tasks === undefined ? <p role="status">読み込み中</p>
      : tasks === null ? <div role="alert">タスクを読み込めませんでした。<button onClick={() => { setTasks(undefined); setRevision(value => value + 1); }}>再試行</button></div>
        : tasks.length ? <ul className="member-list">{tasks.map(task => <li key={task.id} className="task-spread">
          <span>{task.title}</span>{task.dueAt && <small>{dueLabel(toLocalDate(task.dueAt))}</small>}</li>)}</ul>
          : <small>未完了のタスクはありません</small>}
    <h3>個人タスクを追加</h3>
    <MyTaskAdd {...add} onCreated={() => { setTasks(undefined); setRevision(value => value + 1); }} />
  </section>;
}

export function MemberDetailPage({
  team, userId, memberId, conditions = conditionRepository, tasks = taskRepository,
  loadMyCondition = defaultLoadMyCondition, myTasks = defaultListMyTasks, taskAdd = {},
}: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>();
  const [revision, setRevision] = useState(0);
  const stopped = team.status === "stopped";
  const self = memberId === userId;
  const tick = useDayRefresh(!stopped);
  useEffect(() => {
    if (stopped) return;
    let active = true;
    const others = self ? Promise.resolve(undefined) : conditions.load(team.id).catch(() => null);
    void Promise.all([tasks.load(team.id), others]).then(([data, list]) => {
      if (active) setLoaded({ data, condition: list?.find(item => item.id === memberId), conditionFailed: list === null });
    }, () => { if (active) setLoaded(null); });
    return () => { active = false; };
  }, [team.id, memberId, self, tasks, conditions, revision, tick, stopped]);

  const back = <Link className="member-back" to={`/t/${encodeURIComponent(team.id)}/members`}><ArrowLeft aria-hidden="true" />メンバーに戻る</Link>;
  const title = <h1><Users aria-hidden="true" />{self ? "あなた" : memberName(memberId)}</h1>;
  if (stopped) return <main className="content task-page">{back}{title}<p role="status">停止中のチームではメンバーの詳細を表示しません。</p></main>;
  if (!loaded) return <main className="content task-page">{back}{title}{loaded === null
    ? <div role="alert">メンバーを読み込めませんでした。<button onClick={() => { setLoaded(undefined); setRevision(value => value + 1); }}>再試行</button></div>
    : <p role="status">メンバーを読み込み中</p>}</main>;

  const member = loaded.data.members.find(item => item.id === memberId);
  if (!member || !loaded.data.members.some(item => item.id === userId)) {
    return <main className="content task-page">{back}{title}<p role="alert">このチームにこのメンバーはいません。</p></main>;
  }
  const assigned = loaded.data.tasks.filter((task: Task) => task.groupId === team.id && task.kind === "team" && task.assigneeIds.includes(memberId));
  return <main className="content task-page">{back}
    <header className="task-spread">{title}<div className="task-people">
      <span className="task-initial" aria-hidden="true">{memberInitial(member.name)}</span></div>
      <small>{member.role === "owner" ? "作成者" : "メンバー"}</small></header>
    <section className="other-tasks" aria-labelledby="member-today"><h2 id="member-today">今日</h2>
      {self ? <OwnToday load={loadMyCondition} tick={tick} />
        : loaded.conditionFailed ? <p role="alert">今日の目安を読み込めませんでした。</p>
          : loaded.condition ? <TodayShared condition={loaded.condition} /> : <p>{stateLabels.hidden}</p>}
      {self ? <small>チームに見える範囲は <Link to={`/t/${encodeURIComponent(team.id)}/settings#share`}>共有設定</Link> で選べます。体の状態を判定するものではありません。</small>
        : <small>本人が選んだ共有範囲です。これは今日の余裕の目安で、体の状態を判定するものではありません。</small>}
    </section>
    <section className="other-tasks" aria-labelledby="member-tasks"><h2 id="member-tasks">担当のチームタスク</h2>
      {assigned.length ? <ul className="member-list">{assigned.map(task => <li key={task.id} className="task-spread">
        <span>{task.title}</span><small>{statusLabels[task.status]}・{dueLabel(task.dueAt)}</small></li>)}</ul>
        : <small>担当のチームタスクはありません</small>}
    </section>
    {self && !stopped && <OwnTasks load={myTasks} add={taskAdd} />}
  </main>;
}
