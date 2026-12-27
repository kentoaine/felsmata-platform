import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Member } from "../teams/members";
import { canEditTask, statusLabels, type Task, type TaskDates, type TaskPatch, type TaskRepository, type TaskType } from "./tasks";

interface Props {
  task?: Task; kind: Task["kind"]; groupId: string; userId: string; readOnly?: boolean; pendingRequest?: boolean;
  members: Member[]; types: TaskType[]; repository: TaskRepository; dates?: TaskDates;
  onClose: () => void; onSaved: (kind: Task["kind"]) => void;
}

function Choices<T extends string>({ label, options, value, change, disabled }: {
  label: string; options: Record<T, string>; value: T; change: (value: T) => void; disabled?: boolean;
}) {
  return <fieldset className="task-choices" disabled={disabled}><legend>{label}</legend>
    {(Object.keys(options) as T[]).map(id => <label key={id}>
      <input name={label} type="radio" checked={value === id} onChange={() => change(id)} />{options[id]}
    </label>)}
  </fieldset>;
}

export function TaskEditor({ task, dates, kind: initialKind, groupId, userId, members, types, repository, readOnly,
  pendingRequest, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fields = useRef<HTMLFieldSetElement>(null);
  const movedDate = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const field = movedDate.current;
    field?.focus({ preventScroll: true });
    if (field && fields.current && fields.current.scrollHeight > fields.current.clientHeight) {
      field.scrollIntoView({ block: "center" });
    }
    return () => element?.close();
  }, []);
  const [saved, setSaved] = useState(task);
  const [kind, setKind] = useState(task?.kind ?? initialKind);
  const [title, setTitle] = useState(task?.title ?? "");
  const [typeId, setType] = useState(task?.typeId ?? types[0]?.id ?? "");
  const [status, setStatus] = useState(task?.status ?? "todo");
  const [start, setStart] = useState(dates?.startAt ?? task?.startAt ?? "");
  const [due, setDue] = useState(dates?.dueAt ?? task?.dueAt ?? "");
  const [assigned, setAssigned] = useState(task?.assigneeIds ?? []);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [planFailed, setPlanFailed] = useState(false);
  const member = readOnly ? undefined : members.find(person => person.id === userId);
  const canEdit = saved ? canEditTask(saved, member) : Boolean(member);
  const canStatus = canEdit || Boolean(member && (saved?.createdBy === userId || (kind === "team" && saved?.assigneeIds.includes(userId))));
  const canAssign = member && kind === "team" && saved?.linkDirection !== "to_group";
  const canPlan = member && saved?.kind === "team" && saved.status !== "done" && saved.assigneeIds.includes(userId);
  const alreadyPlanned = Boolean(saved?.linkedFmTaskId);
  const reversed = Boolean(start && due && start > due);
  const tooLong = [...title.trim()].length > 120;
  const valid = title.trim() !== "" && !tooLong && typeId !== "" && !reversed;
  function close() {
    if (deleting) {
      setDeleting(false);
      setError("");
      return;
    }
    if (saved && saved !== task) onSaved(saved.kind);
    else onClose();
  }
  async function remove() {
    if (!saved || !canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      await repository.remove(groupId, saved.id);
      onSaved(saved.kind);
    } catch {
      setError("タスクを削除できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }
  async function plan() {
    if (!canPlan || busy || alreadyPlanned) return;
    setBusy(true);
    setPlanFailed(false);
    try {
      const linkedFmTaskId = await repository.plan(groupId, saved.id);
      setSaved({ ...saved, linkedFmTaskId, linkDirection: "to_felsmata" });
    } catch {
      setPlanFailed(true);
    } finally {
      setBusy(false);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid || !(canStatus || canAssign)) return;
    setBusy(true);
    setError("");
    let current = saved;
    try {
      if (!current) {
        const draft = { title: title.trim(), typeId, kind, startAt: start || null, dueAt: due || null };
        const id = await repository.create(groupId, draft);
        current = { ...draft, id, groupId, status: "todo", createdBy: userId, assigneeIds: [] };
        setSaved(current);
      }
      const patch: TaskPatch = {};
      if (canStatus && current.status !== status) patch.status = status;
      if (canEdit) {
        if (current.title !== title.trim()) patch.title = title.trim();
        if (current.typeId !== typeId) patch.typeId = typeId;
        if ((current.startAt ?? "") !== start) patch.startAt = start || null;
        if ((current.dueAt ?? "") !== due) patch.dueAt = due || null;
      }
      if (Object.keys(patch).length) {
        await repository.update(groupId, current.id, patch);
        current = { ...current, ...patch };
        setSaved(current);
      }
      if (canAssign) for (const { id } of members) {
        const selected = assigned.includes(id);
        if (current.assigneeIds.includes(id) === selected) continue;
        await repository.assign(groupId, current.id, id, selected);
        current = { ...current, assigneeIds: selected ? [...current.assigneeIds, id] : current.assigneeIds.filter(other => other !== id) };
        setSaved(current);
      }
      onSaved(kind);
    } catch {
      setError(current !== task ? "一部を保存しました。残りの変更をもう一度保存してください。" : "保存できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="task-editor" aria-labelledby="task-editor-title" onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }}>
    {deleting && saved ? <fieldset className="task-fields" disabled={busy}>
      <h2 id="task-editor-title">タスクを削除しますか</h2>
      <strong>{saved.title}</strong>
      <p>グループから削除します。この操作は取り消せません。</p>
      {pendingRequest && <small>返答待ちの依頼も取り消されます。</small>}
      {error && <p role="alert">{error}</p>}
      <div className="task-actions">
        <button type="button" autoFocus onClick={close}>戻る</button>
        <button type="button" onClick={() => void remove()}>削除する</button>
      </div>
    </fieldset> : <form className="task-edit-form" onSubmit={event => void save(event)}>
      <fieldset ref={fields} className="task-fields" disabled={busy}>
        <h2 id="task-editor-title">{saved?.title ?? "タスクを追加"}</h2>
        {canEdit ? <>
          <label>題名<input required value={title} onChange={event => setTitle(event.target.value)} aria-invalid={tooLong} /></label>
          {tooLong && <small role="alert">題名は120字以内で入力してください。</small>}
          {!saved && <Choices label="区分" value={kind} change={setKind} options={{ team: "チーム", personal: "個人" }} />}
          <Choices label="種類" value={typeId} change={setType} options={Object.fromEntries(types.map(type => [type.id, type.name]))} />
        </> : <p>{kind === "team" ? "チーム" : "個人"} · {types.find(type => type.id === typeId)?.name}</p>}
        {task && dates && <small>移動前の{task.startAt ? `期間 ${task.startAt} 〜 ${task.dueAt}` : `期限 ${task.dueAt}`}</small>}
        <div className="task-dates">
          <label>開始日<input type="date" value={start} max={due || undefined} disabled={!canEdit}
            ref={dates?.startAt ? movedDate : undefined} onChange={event => setStart(event.target.value)} /></label>
          <label>期限<input type="date" value={due} min={start || undefined} disabled={!canEdit}
            ref={dates && !dates.startAt ? movedDate : undefined} onChange={event => setDue(event.target.value)} /></label>
        </div>
        {reversed && <small role="alert">開始日は期限以前の日付を選んでください。</small>}
        {kind === "team" ? <fieldset className="task-choices" disabled={!canAssign}><legend>担当</legend>
          {members.map(person => <label key={person.id}><input type="checkbox" checked={assigned.includes(person.id)}
            onChange={event => setAssigned(event.target.checked ? [...assigned, person.id] : assigned.filter(id => id !== person.id))} />{person.name}</label>)}
        </fieldset> : <p>担当 {members.find(person => person.id === (saved?.createdBy ?? userId))?.name}</p>}
        {saved && <Choices label="状態" value={status} change={setStatus} options={statusLabels} disabled={!canStatus} />}
        {canPlan && (!alreadyPlanned || saved.linkDirection === "to_felsmata") && <small id="task-plan-note">取り込んだあとの題名・期限の変更はこちらには反映されません</small>}
        {canPlan && (alreadyPlanned
          ? <p role="status">入れました。FELSMATA で確認してください</p>
          : <div className="task-actions">
            {planFailed && <span role="alert">Inbox に入れられませんでした。</span>}
            <button type="button" aria-describedby="task-plan-note" onClick={() => void plan()}>{planFailed ? "再試行" : "FELSMATA の Inbox に入れる"}</button>
          </div>)}
      </fieldset>
      <fieldset className="task-actions task-editor-actions" disabled={busy}>
        {pendingRequest && !readOnly && <small id="task-request-warning">返答待ちの依頼があります。担当を決めるかタスクを変更して保存すると、この依頼は取り消されます。</small>}
        {error && <p role="alert">{error}</p>}
        {saved && canEdit && <button type="button" className="task-delete" onClick={() => { setError(""); setDeleting(true); }}>削除</button>}
        <button type="button" onClick={close}>{saved ? "閉じる" : "やめる"}</button>
        {(canStatus || canAssign) && <button className="primary" disabled={!valid}
          aria-describedby={pendingRequest ? "task-request-warning" : undefined}>{saved ? "保存" : "追加する"}</button>}
      </fieldset>
    </form>}
  </dialog>;
}
