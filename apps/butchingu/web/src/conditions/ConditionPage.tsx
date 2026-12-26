import { useEffect, useState } from "react";
import { ChartNoAxesColumn, Lock } from "lucide-react";
import { Link } from "react-router-dom";
import {
  axisLabels, conditionRepository, levelLabels, sortConditions, stateLabels,
  type Axes, type Band, type ConditionRepository, type Level, type MemberCondition, type WeeklyLoadRepository,
} from "./conditions";
import { timeLabel, todayLabel } from "../day";
import { useDayRefresh } from "../dayRefresh";
import { loadMyCondition } from "./myCondition";
import { memberInitial } from "../teams/members";
import { WeeklyLoad } from "./WeeklyLoad";

const bandCount: Record<Band, number> = { low: 1, mid: 2, high: 3 };
const levelCount: Record<Level, number> = { low: 1, steady: 2, good: 3 };
const legend = ["good", "steady", "low", "unshared"] as const;
const legendLabels = { ...levelLabels, unshared: `${stateLabels.hidden}・${stateLabels.waiting}` };

function Segments({ filled, className }: { filled: number; className: string }) {
  return <span className={className} aria-hidden="true">
    {[0, 1, 2].map(index => <i key={index} data-filled={index < filled} />)}
  </span>;
}

function State({ member }: { member: MemberCondition }) {
  if (member.state === "hidden") return <span className="condition-state" data-tone="unshared">
    <Lock className="condition-lock" aria-hidden="true" /><span className="condition-chip">{stateLabels.hidden}</span>
  </span>;
  const shared = member.state === "shared";
  return <span className="condition-state" data-tone={shared ? member.level : "waiting"}>
    <Segments className="condition-level" filled={shared ? levelCount[member.level] : 0} />
    <span className="condition-chip">{shared ? levelLabels[member.level] : stateLabels.waiting}</span>
  </span>;
}

function Axis({ axis, band }: { axis: keyof Axes; band: Band | null | undefined }) {
  const { name, bands } = axisLabels[axis];
  const word = band ? bands[band] : undefined;
  return <td className="condition-axis" data-axis={axis} title={word && `${name} ${word}`}>
    <Segments className="condition-band" filled={band ? bandCount[band] : 0} />
    {word && <small>{word}</small>}
  </td>;
}

function Summary({ members }: { members: MemberCondition[] }) {
  const count = (key: typeof legend[number]) => members.filter(member =>
    member.state === "shared" ? member.level === key : key === "unshared").length;
  const shared = members.length - count("unshared");
  return <section className="condition-card condition-summary" aria-labelledby="condition-summary">
    <header className="condition-spread"><h2 id="condition-summary">チームの余裕</h2><small>共有 {shared}人 / 全 {members.length}人</small></header>
    <ul>{legend.map(key => <li key={key} data-tone={key}>
      {key === "unshared" ? <Lock className="condition-lock" aria-hidden="true" /> : <i aria-hidden="true" />}
      <span>{legendLabels[key]}</span><strong>{count(key)}人</strong>
    </li>)}</ul>
    <span className="condition-stack" aria-hidden="true">
      {legend.map(key => count(key) > 0 && <i key={key} data-tone={key} style={{ flexGrow: count(key) }} />)}
    </span>
  </section>;
}

function SyncGuide({ groupId, userId }: { groupId: string; userId: string }) {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    void loadMyCondition(userId).then(today => {
      if (active) setMissing(today === null);
    }, () => { if (active) setMissing(false); });
    return () => { active = false; };
  }, [userId]);
  if (!missing) return null;
  return <section className="condition-card condition-sync" aria-labelledby="condition-sync">
    <h2 id="condition-sync">今日の余力はまだ届いていません</h2>
    <p>iPhone の FELSTUNING に同じアカウントでログインし、初期設定を終えてホームを開いてください。</p>
    <p>共有を許可すると、チームには余力の段階だけが自動で届きます。健康の実測値は届きません。</p>
    <Link to={`/t/${encodeURIComponent(groupId)}/settings#share`}>共有設定を開く</Link>
  </section>;
}

type Loaded = { members: MemberCondition[]; loadedAt: Date; tick: number };
type Props = { groupId: string; userId: string; stopped?: boolean; repository?: ConditionRepository; loadRepository?: WeeklyLoadRepository };
export function ConditionPage({ groupId, userId, stopped, repository = conditionRepository, loadRepository }: Props) {
  const [loaded, setData] = useState<Loaded | { tick: number; failed: true }>();
  const [revision, setRevision] = useState(0);
  function reload() {
    setData(undefined);
    setRevision(value => value + 1);
  }
  const tick = useDayRefresh(!stopped);
  const data = loaded?.tick === tick ? ("failed" in loaded ? null : loaded) : undefined;
  useEffect(() => {
    if (stopped) return;
    let active = true;
    void repository.load(groupId).then(members => {
      if (active) setData({ members: sortConditions(members), loadedAt: new Date(), tick });
    }, () => { if (active) setData({ tick, failed: true }); });
    return () => { active = false; };
  }, [groupId, repository, revision, tick, stopped]);

  const updates = data?.members.flatMap(member => member.state === "shared" ? [Date.parse(member.updatedAt)] : []) ?? [];
  const latest = updates.length ? new Date(Math.max(...updates)).toISOString() : undefined;
  const header = <header className="condition-heading">
    <h1><ChartNoAxesColumn aria-hidden="true" />コンディション</h1>
    {data && <p>{todayLabel(data.loadedAt)}{latest && `・最終更新 ${timeLabel(latest)}`}</p>}
  </header>;
  if (stopped) return <main className="content condition-page">{header}<p role="status">停止中のチームでは状態を表示しません。</p></main>;
  const load = <WeeklyLoad key={groupId} groupId={groupId} userId={userId} repository={loadRepository} />;
  if (!data) return <main className="content condition-page">{header}{load}{data === null
    ? <div role="alert">状態を読み込めませんでした。<button onClick={reload}>再試行</button></div>
    : <p role="status">状態を読み込み中</p>}</main>;

  return <main className="content condition-page">{header}
    {data.members.some(member => member.id === userId && member.state !== "shared") &&
      <SyncGuide key={userId} groupId={groupId} userId={userId} />}
    {load}
    <Summary members={data.members} />
    <section className="condition-card" aria-labelledby="condition-members">
      <header className="condition-spread"><h2 id="condition-members">メンバー</h2><small>余裕が少ない順</small></header>
      <div className="condition-scroll" tabIndex={0} role="region" aria-label="メンバーの状態"><table>
        <thead><tr><th scope="col">メンバー</th><th scope="col">状態</th>
          <th scope="col">{axisLabels.sleep.name}</th><th scope="col">{axisLabels.schedule.name}</th><th scope="col">更新</th></tr></thead>
        <tbody>{data.members.map(member => {
          const shared = member.state === "shared" ? member : undefined;
          return <tr key={member.id}>
            <th scope="row"><span className="condition-member"><span className="condition-initial" aria-hidden="true">{memberInitial(member.name)}</span>
              {member.name}{member.id === userId && "（あなた）"}</span></th>
            <td><State member={member} /></td>
            {shared && !shared.axes
              ? <td colSpan={2} className="condition-overall">軸の段階なし</td>
              : <><Axis axis="sleep" band={shared?.axes?.sleep} /><Axis axis="schedule" band={shared?.axes?.schedule} /></>}
            <td>{shared ? <time dateTime={shared.updatedAt}>{timeLabel(shared.updatedAt)}</time> : "—"}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>
    <small className="condition-note">これは今日の余裕の目安で、体の状態を判定するものではありません。</small>
  </main>;
}
