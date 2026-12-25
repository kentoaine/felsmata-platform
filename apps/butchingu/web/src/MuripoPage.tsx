import { useEffect, useState, type ComponentType } from "react";
import { ArrowLeft, MessageCircle, SquareCheck } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { ApiRequestError } from "./api";
import { useDayRefresh } from "./dayRefresh";
import { attendanceLabels, dateLabel, meetingDate, meetingRepository, nextMeetingRefresh, timeRange,
  type Meeting, type MeetingRepository } from "./meetings";
import { MuripoEditor, type MuripoDestinationProps } from "./MuripoEditor";
import { selectedProposal } from "./muripo";
import "./tasks.css";
import "./meetings.css";

interface Props {
  groupId: string; meetingId: string; userId: string; readOnly?: boolean; repository?: MeetingRepository;
  Destination?: ComponentType<MuripoDestinationProps>;
}

export function MuripoPage({ groupId, meetingId, userId, readOnly, repository = meetingRepository, Destination }: Props) {
  const selected = selectedProposal.safeParse(useLocation().state).data;
  const suggestedKind = selected?.userId === userId && selected.meetingId === meetingId ? selected.suggestion : undefined;
  const [meeting, setMeeting] = useState<Meeting | "missing" | "forbidden" | "failed">();
  const [refresh, setRefresh] = useState({ fromList: false });
  const [refreshFailed, setRefreshFailed] = useState(false);
  const current = typeof meeting === "object" && meeting.id === meetingId && meeting.groupId === groupId ? meeting : undefined;
  const tick = useDayRefresh(true, now => nextMeetingRefresh(now, current ? [current] : []), { onFocus: true });
  useEffect(() => {
    let active = true;
    async function load() {
      if (refresh.fromList) {
        const { meetings, members } = await repository.load(groupId);
        if (!members.some(member => member.id === userId)) throw new ApiRequestError("GET", 403);
        const updated = meetings.find(row => row.id === meetingId && row.groupId === groupId);
        if (updated) return updated;
      }
      return repository.get(groupId, meetingId);
    }
    void load().then(row => {
      if (!active) return;
      setMeeting(row);
      setRefreshFailed(false);
    }, error => {
      if (!active) return;
      if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
        setMeeting(error.status === 404 ? "missing" : "forbidden");
      } else {
        setRefreshFailed(true);
        setMeeting(previous => typeof previous === "object" && previous.id === meetingId && previous.groupId === groupId ? previous : "failed");
      }
    });
    return () => { active = false; };
  }, [groupId, meetingId, userId, repository, refresh, tick]);

  const day = current && meetingDate(current.startAt);
  const ended = current && Date.parse(current.endAt) <= Date.now();
  const canContact = current && !readOnly && !ended && !refreshFailed;
  const participant = current?.participantIds.includes(userId);
  const answer = participant ? current?.attendance?.get(userId) : undefined;
  const retry = <button onClick={() => setRefresh({ fromList: false })}>再試行</button>;
  return <main className="content task-page muripo-page">
    <Link className="member-back" to={`/t/${encodeURIComponent(groupId)}/meetings`}><ArrowLeft aria-hidden="true" />会議の一覧に戻る</Link>
    <header><h1><MessageCircle aria-hidden="true" />無理ぽで会議の連絡</h1>
      {canContact && <p>理由は書かずに連絡できます。手入力と例文に AI の同意は不要です。</p>}
    </header>
    {meeting === "missing" ? <p role="alert">会議が見つかりません。</p>
      : meeting === "failed" || meeting === "forbidden" ? <div role="alert">
        <p>会議を読み込めませんでした。</p>
        {meeting === "forbidden" && <p>ログイン状態とチームの参加権限を確認してください。</p>}{retry}
      </div>
      : current && day ? <>
        <section className="meeting-card muripo-meeting">
          <time dateTime={current.startAt}>{dateLabel(day)} {timeRange(current, day)}</time>
          <h2>{current.title}</h2>
          {answer !== undefined && <small aria-live="polite">現在の出欠は{answer === null ? "未回答" : attendanceLabels[answer]}です。</small>}
          {canContact && !participant && <small>この会議の参加者だけが送信できます。文面はコピーできます。</small>}
          {(readOnly || ended) && <p role="status">{readOnly ? "停止中のチームです。" : "終了した会議です。"}</p>}
          {refreshFailed && <div role="alert">会議を更新できませんでした。{retry}</div>}
        </section>
        <MuripoEditor key={`${groupId}:${meetingId}:${userId}`} meeting={current} disabled={!canContact}
          userId={userId} answer={answer} suggestedKind={participant ? suggestedKind : undefined}
          Destination={participant ? Destination : undefined} onSent={() => setRefresh({ fromList: true })} />
        {canContact && <footer className="task-spread muripo-tasks">
          <small>会議の日程やタスクの担当は変わりません。</small>
          <Link to={`/t/${encodeURIComponent(groupId)}/tasks`}><SquareCheck aria-hidden="true" />チームの分担を確認</Link>
        </footer>}
      </> : <p role="status">会議を読み込み中</p>}
  </main>;
}
