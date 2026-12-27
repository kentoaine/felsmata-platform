import { useEffect, useState } from "react";
import { ApiRequestError } from "../api";
import { msUntilNextDay } from "../day";
import { weeklyLoadRepository, type WeeklyLoadData, type WeeklyLoadRepository } from "./conditions";
import { useDayRefresh } from "../dayRefresh";
import { DeclineSuggestions } from "../muripo/DeclineSuggestions";
import { memberName } from "../teams/members";

const labels = { light: "余裕あり", normal: "ふつう", heavy: "詰まり気味" };
const nextRefresh = (now: Date) => Math.min(msUntilNextDay(now, "calendar"), msUntilNextDay(now, "plan"));
type Props = { groupId: string; userId: string; repository?: WeeklyLoadRepository };

export function WeeklyLoad({ groupId, userId, repository = weeklyLoadRepository }: Props) {
  const [result, setResult] = useState<WeeklyLoadData | "unavailable" | "failed">();
  const [revision, setRevision] = useState(0);
  const tick = useDayRefresh(true, nextRefresh);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    void repository.load(groupId).then(data => {
      if (active) setResult(data);
    }, error => {
      if (active) setResult(error instanceof ApiRequestError && error.status === 404 ? "unavailable" : "failed");
    });
    return () => { active = false; };
  }, [groupId, repository, revision, tick]);

  if (result === "unavailable") return <small>今週の負荷は現在表示できません。</small>;
  if (result === "failed") return <div role="alert">今週の負荷を読み込めませんでした。
    <button onClick={() => setRevision(value => value + 1)}>負荷を再読み込み</button></div>;
  if (!result) return <small aria-live="polite">今週の負荷を読み込み中</small>;

  const { week, members } = result;
  return <section className="condition-card weekly-load" aria-labelledby="weekly-load">
    <header className="condition-spread">
      <h2 id="weekly-load">今週の負荷</h2>
      <small><time dateTime={week.start}>{week.start.replaceAll("-", "/")}</time> 〜 <time dateTime={week.end}>{week.end.replaceAll("-", "/")}</time></small>
    </header>
    {members.length === 0 ? <small>表示するメンバーはいません。</small> : <ul>
      {members.map(member => <li key={member.userId}>
        <strong>{memberName(member.userId)}{member.userId === userId && <span>（あなた）</span>}</strong>
        <span className="condition-chip" data-load={member.load}>{labels[member.load]}</span>
        <small>会議 {member.meetingMinutes}分</small>
        <small>未完了 {member.openTasks}件（今週が期限 {member.dueTasks}件）</small>
        {member.userId === userId && member.load === "heavy" && <DeclineSuggestions groupId={groupId} userId={userId} />}
      </li>)}
    </ul>}
  </section>;
}
