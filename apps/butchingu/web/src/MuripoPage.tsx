import { useEffect, useState, type ComponentType } from "react";
import { ArrowLeft, MessageCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiRequestError } from "./api";
import { useDayRefresh } from "./dayRefresh";
import { dateLabel, meetingDate, meetingRepository, nextMeetingRefresh, timeRange, type Meeting, type MeetingRepository } from "./meetings";
import { MuripoEditor, type MuripoDestinationProps } from "./MuripoEditor";
import "./tasks.css";
import "./meetings.css";
import { PageHeader } from "./PageHeader";

interface Props {
  groupId: string; meetingId: string; readOnly?: boolean; repository?: MeetingRepository;
  Destination?: ComponentType<MuripoDestinationProps>;
}

export function MuripoPage({ groupId, meetingId, readOnly, repository = meetingRepository, Destination }: Props) {
  const [meeting, setMeeting] = useState<Meeting | "missing" | "failed">();
  const [attempt, setAttempt] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const current = typeof meeting === "object" && meeting.id === meetingId && meeting.groupId === groupId ? meeting : undefined;
  const tick = useDayRefresh(true, now => nextMeetingRefresh(now, current ? [current] : []));
  useEffect(() => {
    let active = true;
    void repository.get(groupId, meetingId).then(row => {
      if (!active) return;
      setMeeting(row);
      setRefreshFailed(false);
    }, error => {
      if (!active) return;
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
        setMeeting(error.status === 404 ? "missing" : "failed");
      } else {
        setRefreshFailed(true);
        setMeeting(previous => typeof previous === "object" && previous.id === meetingId && previous.groupId === groupId ? previous : "failed");
      }
    });
    return () => { active = false; };
  }, [groupId, meetingId, repository, attempt, tick]);

  const day = current && meetingDate(current.startAt);
  const ended = current && Date.parse(current.endAt) <= Date.now();
  const retry = <button onClick={() => setAttempt(value => value + 1)}>再試行</button>;
  return <main className="content task-page muripo-page">
    <Link className="member-back" to={`/t/${encodeURIComponent(groupId)}/meetings`}><ArrowLeft aria-hidden="true" />会議の一覧に戻る</Link>
    <PageHeader title="無理ぽ" Icon={MessageCircle} />
    <p className="page-note">無理ぽは、あなたの申告です。押すことも送ることも、コンディションの段階とは関係なくできます。</p>
    {meeting === "missing" ? <p role="alert">会議が見つかりません。</p>
      : meeting === "failed" ? <div role="alert">会議を読み込めませんでした。{retry}</div>
      : current && day ? <>
        <section className="meeting-card muripo-meeting">
          <time dateTime={current.startAt}>{dateLabel(day)} {timeRange(current, day)}</time>
          <h2>{current.title}</h2>
          {(readOnly || ended) && <p role="status">{readOnly ? "停止中のチームです。" : "終了した会議です。"}</p>}
          {refreshFailed && <div role="alert">会議を更新できませんでした。{retry}</div>}
        </section>
        <MuripoEditor key={`${groupId}:${meetingId}`} meeting={current} disabled={!!readOnly || !!ended || refreshFailed} Destination={Destination} />
      </> : <p role="status">会議を読み込み中</p>}
  </main>;
}
