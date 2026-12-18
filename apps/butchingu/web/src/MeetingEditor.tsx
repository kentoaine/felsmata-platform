import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ApiRequestError } from "./api";
import { meetingDate, meetingTime, meetingUrl, type Meeting, type MeetingDraft, type MeetingRepository } from "./meetings";
import type { Member } from "./tasks";

interface Props {
  groupId: string; meeting?: Meeting; members: Member[]; repository: MeetingRepository;
  onClose: () => void; onSaved: () => void;
}

const dayMs = 86_400_000;

function changes(meeting: Meeting, draft: MeetingDraft) {
  const patch: Partial<MeetingDraft> = {};
  if (meeting.title !== draft.title) patch.title = draft.title;
  if (meeting.meetingUrl !== draft.meetingUrl) patch.meetingUrl = draft.meetingUrl;
  for (const key of ["startAt", "endAt"] as const) {
    if (meetingDate(meeting[key]) !== meetingDate(draft[key]) || meetingTime(meeting[key]) !== meetingTime(draft[key])) {
      patch[key] = draft[key];
    }
  }
  if (meeting.participantIds.length !== draft.participantIds.length || draft.participantIds.some(id => !meeting.participantIds.includes(id))) {
    patch.participantIds = draft.participantIds;
  }
  return patch;
}

export function MeetingEditor({ groupId, meeting, members, repository, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const today = meetingDate(Date.now());
  const initialDate = meeting ? meetingDate(meeting.startAt) : today;
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [day, setDay] = useState(initialDate);
  const [start, setStart] = useState(meeting ? meetingTime(meeting.startAt) : "");
  const [end, setEnd] = useState(meeting ? meetingTime(meeting.endAt) : "");
  const [overnight, setOvernight] = useState(Boolean(meeting && initialDate !== meetingDate(meeting.endAt)));
  const [people, setPeople] = useState(meeting?.participantIds ?? []);
  const [url, setUrl] = useState(meeting?.meetingUrl ?? "");
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const startMs = Date.parse(`${day}T${start}:00+09:00`);
  const endMs = Date.parse(`${day}T${end}:00+09:00`) + (overnight ? dayMs : 0);
  const tooLong = [...title.trim()].length > 120;
  const badTime = Boolean(day && start && end && !(endMs > startMs && endMs - startMs <= dayMs));
  const badLink = Boolean(url.trim() && !meetingUrl.safeParse(url.trim()).success);
  const valid = title.trim() && !tooLong && day && start && end && !badTime && !badLink;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    const draft = {
      title: title.trim(), startAt: new Date(startMs).toISOString(), endAt: new Date(endMs).toISOString(),
      meetingUrl: url.trim() || null, participantIds: people,
    };
    setBusy(true);
    setError("");
    try {
      if (meeting) {
        const patch = changes(meeting, draft);
        if (Object.keys(patch).length) await repository.update(groupId, meeting.id, patch);
      } else await repository.create(groupId, draft);
      onSaved();
    } catch (cause) {
      setError(cause instanceof ApiRequestError && cause.status === 409
        ? "参加者を確認してください。チームのメンバーが変わった可能性があります。"
        : "会議を保存できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!meeting || busy) return;
    setBusy(true);
    setError("");
    try {
      await repository.remove(groupId, meeting.id);
      onSaved();
    } catch {
      setError("会議を削除できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="task-editor meeting-editor" aria-labelledby="meeting-editor-title" onCancel={event => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <h2 id="meeting-editor-title">{deleting ? "会議を削除しますか" : meeting ? "会議を編集" : "会議を登録"}</h2>
    {deleting && meeting ? <fieldset className="task-fields" disabled={busy}>
      <strong>{meeting.title}</strong>
      {error && <p role="alert">{error}</p>}
      <div className="task-actions">
        <button type="button" onClick={() => { setError(""); setDeleting(false); }}>戻る</button>
        <button type="button" onClick={() => void remove()}>削除する</button>
      </div>
    </fieldset> : <form onSubmit={event => void save(event)}>
      <fieldset className="task-fields" disabled={busy}>
        <label>題名<input required value={title} aria-invalid={tooLong} onChange={event => setTitle(event.target.value)} /></label>
        {tooLong && <small role="alert">題名は120字以内で入力してください。</small>}
        <label>日付<input type="date" required min={initialDate < today ? initialDate : today} value={day} onChange={event => setDay(event.target.value)} /></label>
        <div className="task-dates">
          <label>開始<input type="time" required value={start} onChange={event => setStart(event.target.value)} /></label>
          <label>終了<input type="time" required value={end} onChange={event => setEnd(event.target.value)} /></label>
        </div>
        <div className="task-spread">
          <small>日本時間</small>
          <label><input type="checkbox" checked={overnight} onChange={event => setOvernight(event.target.checked)} />翌日に終了</label>
        </div>
        {badTime && <small role="alert">終了は開始より後、24時間以内にしてください。</small>}
        <fieldset className="task-choices"><legend>参加者</legend>
          {members.map(person => <label key={person.id}><input type="checkbox" checked={people.includes(person.id)}
            onChange={event => setPeople(event.target.checked ? [...people, person.id] : people.filter(id => id !== person.id))} />{person.name}</label>)}
        </fieldset>
        <label>会議リンク（任意）<input type="url" placeholder="https://" value={url} aria-invalid={badLink}
          onChange={event => setUrl(event.target.value)} /></label>
        {badLink && <small role="alert">HTTPSの会議リンクを入力してください。</small>}
        {error && <p role="alert">{error}</p>}
        <div className="task-actions">
          {meeting && <button type="button" className="meeting-delete" onClick={() => { setError(""); setDeleting(true); }}>削除</button>}
          <button type="button" onClick={onClose}>やめる</button>
          <button className="primary" disabled={!valid}>{meeting ? "保存" : "登録する"}</button>
        </div>
      </fieldset>
    </form>}
  </dialog>;
}
