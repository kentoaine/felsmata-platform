import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarAccountError } from "../auth/calendar-oauth";
import { readGoogleCalendar, type CalendarMeeting } from "./google-calendar";
import { dayMs } from "../day";
import { dateLabel, meetingDate, meetingTime, timeRange, type MeetingRepository } from "./meetings";

interface Props {
  groupId: string; userId: string; teamName?: string; repository: MeetingRepository;
  onClose: (changed: boolean) => void;
}

function when({ startAt, endAt }: CalendarMeeting["draft"]) {
  if (!Number.isFinite(Date.parse(startAt)) || !Number.isFinite(Date.parse(endAt))) return "";
  const day = meetingDate(startAt);
  if (Date.parse(endAt) - Date.parse(startAt) > dayMs) {
    return `${dateLabel(day)} ${meetingTime(startAt)}〜${dateLabel(meetingDate(endAt))} ${meetingTime(endAt)}`;
  }
  return `${dateLabel(day)} ${timeRange({ startAt, endAt }, day)}`;
}

export function CalendarImport({ groupId, userId, teamName, repository, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<CalendarMeeting[]>();
  const [registered, setRegistered] = useState(new Set<string>());
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let keys: Set<string> | undefined;
      try {
        keys = await repository.googleImports(groupId);
        if (signal.aborted) return;
        const meetings = await readGoogleCalendar(groupId, userId, signal);
        if (signal.aborted) return;
        setRegistered(keys);
        setItems(meetings);
      } catch (cause) {
        if (signal.aborted) return;
        if (!keys) setError("登録済みの会議を確認できませんでした。もう一度お試しください。");
        else if (cause instanceof CalendarAccountError) setError("ログイン中の Google アカウントと一致しません。");
        else setError("予定を読み込めませんでした。Google カレンダーの許可を確認して、もう一度お試しください。");
      }
    }
    void load();
    return () => controller.abort();
  }, [groupId, userId, repository]);

  async function save() {
    if (busy || !items || !selected.length) return;
    setBusy(true);
    setError("");
    const done = new Set(registered);
    try {
      for (const { key, draft, reason } of items) {
        if (!dialog.current) return;
        if (reason || done.has(key) || !selected.includes(key)) continue;
        await repository.create(groupId, draft, { googleEventKey: key, userId });
        done.add(key);
      }
      onClose(true);
    } catch {
      try {
        for (const key of await repository.googleImports(groupId)) done.add(key);
      } catch {
        setError("登録状況を確認できませんでした。一度閉じて読み込み直してください。");
      }
      const remaining = selected.filter(key => !done.has(key));
      setChanged(true);
      setSelected(remaining);
      setRegistered(done);
      if (remaining.length) setError(previous => previous || "登録できなかった予定があります。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="task-editor calendar-import" aria-labelledby="calendar-import-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(changed); }}>
    <h2 id="calendar-import-title">予定を選ぶ</h2>
    <small>Google カレンダー・14日間・日本時間</small>
    <p>選んだ予定の題名・日時・会議リンクを{teamName ? `「${teamName}」` : "このチーム"}で共有します。</p>
    {!items && !error && <p role="status">予定を読み込み中</p>}
    {items?.length === 0 && <p role="status">時間指定の予定はありません。</p>}
    {items && items.length > 0 && <ul className="member-list calendar-choices">
      {items.map(({ key, draft, reason }) => {
        const blocked = registered.has(key) ? "登録済み" : reason;
        return <li key={key}><label>
          <input type="checkbox" disabled={busy || Boolean(blocked)} checked={selected.includes(key)}
            onChange={event => setSelected(event.target.checked ? [...selected, key] : selected.filter(id => id !== key))} />
          <span><strong>{draft.title || "（無題）"}</strong>
            <small>{when(draft)}</small>
            {draft.meetingUrl && !blocked && <small>{draft.meetingUrl}</small>}
            {blocked && <small>{blocked}</small>}
          </span>
        </label></li>;
      })}
    </ul>}
    {error && <p role="alert">{error}</p>}
    <div className="task-actions">
      <button disabled={busy} onClick={() => onClose(changed)}>閉じる</button>
      {items && items.length > 0 && <button className="primary" disabled={busy || !selected.length} onClick={() => void save()}>
        {busy ? "登録中" : selected.length ? `選んだ${selected.length}件を登録` : "選んだ予定を登録"}</button>}
    </div>
  </dialog>;
}
