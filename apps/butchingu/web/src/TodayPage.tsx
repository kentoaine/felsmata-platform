import { useCallback, useEffect, useState, type ReactNode } from "react";
import { House, MessageCircle, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { ConditionState, ConditionSummary } from "./ConditionPage";
import { conditionRepository, sortConditions, type ConditionRepository } from "./conditions";
import { useDayRefresh } from "./dayRefresh";
import { dateLabel, meetingDate, meetingRepository, timeRange, type MeetingRepository } from "./meetings";
import { PageHeader } from "./PageHeader";
import { canDistribute, memberInitial, taskRepository, type TaskRepository } from "./tasks";
import "./condition.css";
import "./meetings.css";
import "./tasks.css";

function useSection<T>(load: () => Promise<T>, tick: number) {
  const [state, setState] = useState<{ value: T } | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then(value => { if (active) setState({ value }); }, () => { if (active) setState(null); });
    return () => { active = false; };
  }, [load, attempt, tick]);
  return { state, retry: () => { setState(undefined); setAttempt(value => value + 1); } };
}

function Card({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="today-card" aria-labelledby={`today-${id}`}>
    <header className="task-spread"><h2 id={`today-${id}`}>{title}</h2>{aside}</header>
    {children}
  </section>;
}

function Pending({ failed, what, retry }: { failed: boolean; what: string; retry: () => void }) {
  return !failed ? <p role="status">{what}を読み込み中</p>
    : <div role="alert">{what}を読み込めませんでした。<button onClick={retry}>再試行</button></div>;
}

interface Props {
  groupId: string; userId: string; readOnly?: boolean;
  meetings?: Pick<MeetingRepository, "load">; conditions?: ConditionRepository; tasks?: Pick<TaskRepository, "load">;
}
export function TodayPage({ groupId, userId, readOnly, meetings = meetingRepository, conditions = conditionRepository, tasks = taskRepository }: Props) {
  const tick = useDayRefresh();
  const base = `/t/${encodeURIComponent(groupId)}`;
  const meetingSection = useSection(useCallback(() => meetings.load(groupId), [meetings, groupId]), tick);
  const conditionSection = useSection(useCallback(() => conditions.load(groupId), [conditions, groupId]), tick);
  const taskSection = useSection(useCallback(() => tasks.load(groupId), [tasks, groupId]), tick);
  const today = meetingDate(Date.now());
  const todays = meetingSection.state?.value.meetings.filter(meeting => meetingDate(meeting.startAt) === today);
  const members = conditionSection.state && sortConditions(conditionSection.state.value);
  const self = members?.find(member => member.id === userId);
  const unassigned = taskSection.state?.value.tasks.filter(task => canDistribute(task, groupId)).length;

  return <main className="content task-page today-page">
    <PageHeader title="今日" Icon={House}><p className="page-note">{dateLabel(today)}</p></PageHeader>
    <div className="today-grid">
      <Card id="meetings" title="今日の会議" aside={todays && <strong className="today-count">{todays.length}<small>件</small></strong>}>
        {!todays ? <Pending failed={meetingSection.state === null} what="会議" retry={meetingSection.retry} />
          : todays.length ? <ul className="today-meetings">{todays.map(meeting => {
            const ended = Date.parse(meeting.endAt) <= Date.now();
            return <li key={meeting.id} data-ended={ended}>
              <time dateTime={meeting.startAt}>{timeRange(meeting, today)}</time>
              <span className="today-meeting-title"><strong>{meeting.title}</strong>
                <small><Users aria-hidden="true" />{meeting.participantIds.length}人</small></span>
              {ended ? <small>終了</small> : !readOnly && <Link className="today-muripo" aria-label={`「${meeting.title}」を無理ぽする`}
                to={`${base}/meetings/${encodeURIComponent(meeting.id)}/muripo`}><MessageCircle aria-hidden="true" />無理ぽ</Link>}
            </li>;
          })}</ul> : <p className="empty-state">今日の会議はありません。<Link className="text-link" to={`${base}/meetings`}>会議を見る</Link></p>}
      </Card>
      <div className="today-side">
        {members ? <ConditionSummary members={members} /> : <Card id="condition" title="チームの余裕">
          <Pending failed={conditionSection.state === null} what="余裕" retry={conditionSection.retry} />
        </Card>}
        {members && <Card id="members" title="メンバー" aside={<Link className="text-link" to={`${base}/condition`}>状態を見る</Link>}>
          <ul className="today-members">{members.map(member => <li key={member.id}>
            <span className="condition-initial" aria-hidden="true">{memberInitial(member.name)}</span>
            <span className="today-member-name">{member.id === userId ? "あなた" : member.name}</span>
            <ConditionState member={member} />
          </li>)}</ul>
          {self?.state === "hidden" && <p className="page-note">あなたの段階はこのチームに見えていません。
            <Link className="text-link" to={`${base}/share`}>共有範囲を選ぶ</Link></p>}
        </Card>}
        <Card id="tasks" title="担当のいないタスク">
          {unassigned === undefined
            ? <Pending failed={taskSection.state === null} what="タスク" retry={taskSection.retry} />
            : <div className="task-spread">
              <strong className="today-count">{unassigned}<small>件</small></strong>
              {unassigned > 0 && !readOnly && <Link className="today-muripo" to={`${base}/tasks`}>配分を見る</Link>}
            </div>}
        </Card>
      </div>
    </div>
    <small className="page-note">余裕は今日の目安で、体の状態を判定するものではありません。</small>
  </main>;
}
