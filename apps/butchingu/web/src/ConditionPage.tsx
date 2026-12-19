import { useEffect, useState } from "react";
import { ChartNoAxesColumn, Lock } from "lucide-react";
import { Link } from "react-router-dom";
import {
  axisLabels, conditionRepository, levelLabels, sortConditions, stateLabels, timeLabel, todayLabel,
  type Axes, type Band, type ConditionRepository, type Level, type MemberCondition,
} from "./conditions";
import { useDayRefresh } from "./dayRefresh";
import { memberInitial } from "./tasks";
import "./condition.css";
import { PageHeader } from "./PageHeader";

const bandCount: Record<Band, number> = { low: 1, mid: 2, high: 3 };
const levelCount: Record<Level, number> = { low: 1, steady: 2, good: 3 };
const legend = ["good", "steady", "low", "unshared"] as const;
const legendLabels = { ...levelLabels, unshared: `${stateLabels.hidden}・${stateLabels.waiting}` };

function Segments({ filled, className }: { filled: number; className: string }) {
  return <span className={className} aria-hidden="true">
    {[0, 1, 2].map(index => <i key={index} data-filled={index < filled} />)}
  </span>;
}

export function ConditionState({ member }: { member: MemberCondition }) {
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

export function ConditionSummary({ members }: { members: MemberCondition[] }) {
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

type Loaded = { members: MemberCondition[]; loadedAt: Date; tick: number };
type Props = { groupId: string; userId: string; stopped?: boolean; repository?: ConditionRepository };
export function ConditionPage({ groupId, userId, stopped, repository = conditionRepository }: Props) {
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
  const header = <PageHeader title="コンディション" Icon={ChartNoAxesColumn}>
    {data && <p className="page-note">{todayLabel(data.loadedAt)}{latest && `・最終更新 ${timeLabel(latest)}`}</p>}
  </PageHeader>;
  if (stopped) return <main className="content condition-page">{header}<p role="status">停止中のチームでは状態を表示しません。</p></main>;
  if (!data) return <main className="content condition-page">{header}{data === null
    ? <div role="alert">状態を読み込めませんでした。<button onClick={reload}>再試行</button></div>
    : <p role="status">状態を読み込み中</p>}</main>;

  const self = data.members.find(member => member.id === userId);
  return <main className="content condition-page">{header}
    {self?.state === "hidden" && <p className="condition-next">あなたの段階は、このチームに見えていません。
      <Link className="text-link" to={`/t/${encodeURIComponent(groupId)}/share`}>共有範囲を選ぶ</Link></p>}
    {self?.state === "waiting" && <p className="condition-next">今日のあなたの余裕は、iPhone の FELSMATA で記録すると更新されます。Web からは記録できません。</p>}
    <ConditionSummary members={data.members} />
    <section className="condition-card" aria-labelledby="condition-members">
      <header className="condition-spread"><h2 id="condition-members">メンバー</h2><small>余裕が少ない順</small></header>
      <div className="condition-scroll"><table>
        <thead><tr><th scope="col">メンバー</th><th scope="col">状態</th>
          <th scope="col">{axisLabels.sleep.name}</th><th scope="col">{axisLabels.schedule.name}</th><th scope="col">更新</th></tr></thead>
        <tbody>{data.members.map(member => {
          const shared = member.state === "shared" ? member : undefined;
          return <tr key={member.id}>
            <th scope="row"><span className="condition-member"><span className="condition-initial" aria-hidden="true">{memberInitial(member.name)}</span>
              {member.name}{member.id === userId && "（あなた）"}</span></th>
            <td><ConditionState member={member} /></td>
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
