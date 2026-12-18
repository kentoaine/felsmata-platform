import { useEffect, useState } from "react";
import { ArrowLeft, MessageCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiRequestError } from "./api";
import { useDayRefresh } from "./dayRefresh";
import { dateLabel, meetingDate, meetingRepository, nextMeetingRefresh, timeRange, type Meeting, type MeetingRepository } from "./meetings";
import "./tasks.css";
import "./meetings.css";

interface Props { groupId: string; meetingId: string; readOnly?: boolean; repository?: MeetingRepository }

export function MuripoPage({ groupId, meetingId, readOnly, repository = meetingRepository }: Props) {
  const [meeting, setMeeting] = useState<Meeting | "missing" | "failed">();
  const [attempt, setAttempt] = useState(0);
  const current = typeof meeting === "object" ? meeting : undefined;
  const tick = useDayRefresh(true, now => nextMeetingRefresh(now, current ? [current] : []));
  useEffect(() => {
    let active = true;
    setMeeting(undefined);
    void repository.get(groupId, meetingId).then(row => {
      if (active) setMeeting(row);
    }, error => {
      if (active) setMeeting(error instanceof ApiRequestError && error.status === 404 ? "missing" : "failed");
    });
    return () => { active = false; };
  }, [groupId, meetingId, repository, attempt, tick]);

  const day = current && meetingDate(current.startAt);
  return <main className="content task-page">
    <Link className="member-back" to={`/t/${encodeURIComponent(groupId)}/meetings`}><ArrowLeft aria-hidden="true" />会議の一覧に戻る</Link>
    <h1><MessageCircle aria-hidden="true" />無理ぽ</h1>
    {meeting === "missing" ? <p role="alert">会議が見つかりません。</p>
      : meeting === "failed" ? <div role="alert">会議を読み込めませんでした。<button onClick={() => setAttempt(value => value + 1)}>再試行</button></div>
      : current && day ? <section className="meeting-card muripo-meeting">
        <time dateTime={current.startAt}>{dateLabel(day)} {timeRange(current, day)}</time>
        <h2>{current.title}</h2>
        <p role="status">{readOnly ? "停止中のチームです。" : Date.parse(current.endAt) <= Date.now() ? "終了した会議です。" : "準備中"}</p>
      </section> : <p role="status">会議を読み込み中</p>}
  </main>;
}
