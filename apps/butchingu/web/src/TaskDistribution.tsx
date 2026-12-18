import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { canDistribute, type Member, type Task, type TaskRepository } from "./tasks";

interface Props {
  groupId: string; userId: string; tasks: Task[]; members: Member[]; repository: TaskRepository;
  onClose: (refresh: boolean) => void;
}

interface Row {
  task: Task;
  userId: string | null;
  result?: "saved" | "changed";
}

export function TaskDistribution({ groupId, userId, tasks, members, repository, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Row[] | null>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    let active = true;
    void repository.suggestDistribution(groupId).then(suggestions => {
      if (!active) return;
      const available = new Map(tasks.filter(task => canDistribute(task, groupId)).map(task => [task.id, task]));
      const people = new Set(members.map(person => person.id));
      setRows(suggestions.flatMap(suggestion => {
        const task = available.get(suggestion.taskId);
        if (!task) return [];
        available.delete(task.id);
        return [{ task, userId: suggestion.userId && people.has(suggestion.userId) ? suggestion.userId : null }];
      }));
    }, () => { if (active) setRows(null); });
    return () => { active = false; };
  }, [groupId, tasks, members, repository, revision]);

  const saved = rows?.filter(row => row.result === "saved").length ?? 0;
  const changed = rows?.some(row => row.result === "changed");
  const pending = rows?.filter(row => row.userId && !row.result) ?? [];
  function close() {
    if (!busy) onClose(failed || saved > 0 || Boolean(changed) || rows?.length === 0);
  }
  function update(row: Row, patch: Partial<Pick<Row, "userId" | "result">>) {
    setRows(current => current?.map(item => item === row ? { ...item, ...patch } : item));
  }
  async function apply() {
    if (busy || !pending.length) return;
    setBusy(true);
    setFailed(false);
    try {
      const latest = await repository.load(groupId);
      const people = new Set(latest.members.map(person => person.id));
      if (!people.has(userId)) throw new Error("グループの所属を確認できませんでした");
      const current = new Map(latest.tasks.filter(task => task.groupId === groupId).map(task => [task.id, task]));
      let skipped = false;
      for (const row of pending) {
        if (!dialog.current?.open) return;
        if (!row.userId) continue;
        const task = current.get(row.task.id);
        if (task?.assigneeIds.includes(row.userId)) {
          update(row, { result: "saved" });
        } else if (!task || !canDistribute(task, groupId) || task.title !== row.task.title
            || task.dueAt !== row.task.dueAt || !people.has(row.userId)) {
          update(row, { result: "changed" });
          skipped = true;
        } else {
          await repository.assign(groupId, task.id, row.userId, true, { ifUnassigned: true });
          update(row, { result: "saved" });
        }
      }
      if (!skipped && dialog.current?.open) onClose(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="task-editor task-distribution" aria-labelledby="distribution-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id="distribution-title">配分を確認</h2>
    {rows === undefined && <p role="status">配分を読み込み中</p>}
    {rows === null && <div role="alert">配分を読み込めませんでした。<button onClick={() => {
      setRows(undefined); setRevision(value => value + 1);
    }}>再試行</button></div>}
    {rows?.length === 0 && <p role="status">配分できるタスクはありません。</p>}
    {rows && rows.length > 0 && <>
      <div className="task-spread">
        <small>未完了の担当件数をもとに提案</small>
        <small role="status">{pending.length} / {rows.length} 件を選択</small>
      </div>
      <ul className="member-list distribution-list">{rows.map(row =>
        <DistributionRow key={row.task.id} row={row} members={members} busy={busy}
          onSelect={id => update(row, { userId: id })} />)}
      </ul>
      {changed && <small role="status">タスクやメンバーが変わった行は外しました。</small>}
      {failed && <p role="alert">{saved ? `${saved}件を反映しました。残りを再試行できます。` : "反映を確認できませんでした。もう一度お試しください。"}</p>}
    </>}
    <div className="task-actions">
      <button disabled={busy} onClick={close}>閉じる</button>
      {rows && rows.length > 0 && <button className="primary" disabled={busy || !pending.length} onClick={() => void apply()}>
        {busy ? "反映中" : failed ? "残りを反映" : "この配分にする"}
      </button>}
    </div>
  </dialog>;
}

function DistributionRow({ row, members, busy, onSelect }: {
  row: Row; members: Member[]; busy: boolean; onSelect: (id: string | null) => void;
}) {
  const { task, userId, result } = row;
  const dueId = `distribution-due-${task.id}`;
  return <li className="task-spread">
    <span>{task.title}
      <small id={dueId}>{task.dueAt ? <time dateTime={task.dueAt}>期限 {task.dueAt}</time> : "期限なし"}</small>
    </span>
    {result === "changed" ? <small>変更あり・対象外</small>
      : result === "saved" ? <small>{members.find(person => person.id === userId)?.name}・反映済み</small>
        : <select aria-label={`「${task.title}」の担当`} aria-describedby={dueId} value={userId ?? ""} disabled={busy}
          onChange={event => onSelect(event.target.value || null)}>
          <option value="">担当なし</option>
          {members.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>}
  </li>;
}
