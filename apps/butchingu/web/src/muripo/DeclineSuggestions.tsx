import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiRequestError } from "../api";
import { dayMs } from "../day";
import { dateLabel, meetingDate, timeRange, type Meeting, type MeetingData } from "../meetings/meetings";
import { declineSuggestions, muripoPath, type DeclineSuggestion } from "./muripo";

const actions = { decline: "辞退を相談", async: "文面での確認に切り替え", reschedule: "日程の変更を相談" };
const reasons = {
  capacity_low: "余力が低めと共有している週", near_deadline: "期限の近いタスクが多い", week_heavy: "今週は会議が多い",
};
const upcoming = (item: DeclineSuggestion) => Date.parse(item.startsAt) > Date.now();

function canSuggest(meeting: Meeting, userId: string) {
  const answer = meeting.attendance?.get(userId);
  return meeting.participantIds.includes(userId) && answer !== "async" && answer !== "declined" && Date.parse(meeting.startAt) > Date.now();
}

export function DeclineSuggestions({ groupId, userId, data }: { groupId: string; userId: string; data?: MeetingData }) {
  const [rows, setRows] = useState<DeclineSuggestion[] | "failed">([]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setRows([]);
    if (data && !data.hasMore && !data.meetings.some(meeting => canSuggest(meeting, userId))) return;
    const controller = new AbortController();
    const { signal } = controller;
    void declineSuggestions(groupId, userId, signal).then(items => {
      if (signal.aborted) return;
      const meetings = new Map(data?.meetings.map(meeting => [meeting.id, meeting]));
      setRows(items.filter(item => {
        if (!upcoming(item)) return false;
        const meeting = meetings.get(item.meetingId);
        return meeting ? canSuggest(meeting, userId) : !data || data.hasMore;
      }));
    }, error => {
      if (!signal.aborted && error instanceof ApiRequestError && error.status >= 500) setRows("failed");
    });
    return () => controller.abort();
  }, [groupId, userId, data, attempt]);
  useEffect(() => {
    if (rows === "failed" || !rows.length) return;
    const next = Math.min(...rows.map(row => Date.parse(row.startsAt)));
    const timer = setTimeout(() => setRows(rows.filter(upcoming)), Math.min(dayMs, next - Date.now()));
    return () => clearTimeout(timer);
  }, [rows]);

  if (rows === "failed") return <div className="decline-suggestions" role="alert">会議の提案を読み込めませんでした。
    <button onClick={() => setAttempt(value => value + 1)}>再試行</button></div>;
  if (!rows.length) return null;
  return <section className="decline-suggestions" aria-label="あなただけの会議の提案">
    <header><strong>あなただけの会議の提案</strong><small>選ぶと下書きが開きます。出欠は自分で決められます。</small></header>
    {rows.map(({ meetingId, title, startsAt, endsAt, suggestion, reason }) => {
      const day = meetingDate(startsAt);
      return <Link key={meetingId} to={muripoPath(groupId, meetingId)} state={{ userId, meetingId, suggestion }}>
        <span><strong>{title}</strong>
          <time dateTime={startsAt}>{dateLabel(day)} {timeRange({ startAt: startsAt, endAt: endsAt }, day)}</time>
          <small>{reasons[reason]}</small>
        </span>
        <span>{actions[suggestion]}<ChevronRight size={18} aria-hidden="true" /></span>
      </Link>;
    })}
  </section>;
}
