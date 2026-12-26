import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiRequestError } from "../api";
import type { Member } from "../teams/members";
import { canDistribute, type DistributionData, type Task, type TaskRepository, type TaskSuggestion } from "./tasks";

interface Props {
  groupId: string; userId: string; tasks: Task[]; members: Member[]; repository: TaskRepository;
  canRequest: boolean;
  onClose: (result: { refresh: boolean; requested: number; unconfirmed: number }) => void;
}

interface Row {
  task: Task;
  suggestion: TaskSuggestion;
  userId: string | null;
  requestId: string;
  result?: "requested" | "changed";
}

const accessHint = "ログイン状態とチームの参加権限を確認してください。";
const reasonLabels = {
  light_week: "今週の負荷が軽い", few_due_in_week: "同じ週の期限が少ない", fewer_recent_requests: "最近の引き受けが少ない",
  fewest_tasks: "未完了の担当が少ない", done_same_type: "同じ種類の経験あり",
};

function shortfallAdvice({ actions }: NonNullable<DistributionData["shortfall"]>) {
  if (!actions.includes("reduce_scope")) return "期限の相談を。";
  return actions.includes("discuss_deadline") ? "範囲を絞るか、期限の相談を。" : "範囲を絞れないか相談を。";
}

function failureReason(error: unknown) {
  if (error instanceof ApiRequestError) {
    if ([401, 403].includes(error.status)) return "permission";
    if ([404, 405].includes(error.status)) return "unavailable";
  }
  return "request";
}

export function TaskDistribution({ groupId, userId, tasks, members, repository, canRequest, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Row[] | null>();
  const [shortfall, setShortfall] = useState<DistributionData["shortfall"]>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof failureReason>>();
  const blocked = failure === "permission" || failure === "unavailable" || !canRequest;
  const hint = failure === "permission" ? accessHint : "今は依頼を利用できません。閉じて一覧を読み直してください。";
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    let active = true;
    void repository.suggestDistribution(groupId).then(({ suggestions, shortfall }) => {
      if (!active) return;
      const available = new Map(tasks.filter(task => canDistribute(task, groupId)).map(task => [task.id, task]));
      const people = new Set(members.map(person => person.id));
      setShortfall(shortfall);
      setRows(suggestions.flatMap(suggestion => {
        const task = available.get(suggestion.taskId);
        if (!task) return [];
        available.delete(task.id);
        const userId = suggestion.userId && people.has(suggestion.userId) ? suggestion.userId : null;
        return [{ task, suggestion, requestId: crypto.randomUUID(), userId }];
      }));
    }, error => {
      if (!active) return;
      setRows(null);
      setFailure(failureReason(error));
    });
    return () => { active = false; };
  }, [groupId, tasks, members, repository, revision]);

  const requested = rows?.filter(row => row.result === "requested").length ?? 0;
  const changed = rows?.filter(row => row.result === "changed").length ?? 0;
  const editable = rows?.filter(row => !row.result) ?? [];
  const pending = editable.filter((row): row is Row & { userId: string } => row.userId !== null);
  function close() {
    const refresh = Boolean(failure) || requested > 0 || changed > 0 || rows?.length === 0 || !canRequest;
    if (!busy) onClose({ refresh, requested, unconfirmed: changed + (failure ? pending.length : 0) });
  }
  function excludeSelf() {
    setRows(current => current?.map(row => row.userId === userId && !row.result ? { ...row, userId: null } : row));
  }
  function update(row: Row, patch: Pick<Row, "userId" | "requestId"> | { result: Row["result"] }) {
    setRows(current => current?.map(item => item === row ? { ...item, ...patch } : item));
  }
  async function sendRequests() {
    if (busy || blocked || !pending.length) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const latest = await repository.load(groupId);
      const people = new Set(latest.members.map(person => person.id));
      if (!people.has(userId)) {
        setFailure("permission");
        return;
      }
      const current = new Map(latest.tasks.filter(task => task.groupId === groupId).map(task => [task.id, task]));
      let sent = 0;
      for (const row of pending) {
        if (!dialog.current?.open) return;
        const task = current.get(row.task.id);
        const existing = latest.requests?.get(row.task.id);
        if (!task || !canDistribute(task, groupId) || !people.has(row.userId)
            || task.title !== row.task.title || task.typeId !== row.task.typeId || task.status !== row.task.status
            || task.dueAt !== row.task.dueAt || task.startAt !== row.task.startAt
            || (existing && (existing.id !== row.requestId || existing.requestedBy !== userId || existing.userId !== row.userId))) {
          update(row, { result: "changed" });
          continue;
        }
        if (!latest.requests) {
          setFailure("unavailable");
          return;
        }
        if (!existing) {
          try {
            await repository.requestTask(groupId, {
              id: row.requestId, taskId: task.id, requestedBy: userId, userId: row.userId,
            });
          } catch (error) {
            if (!(error instanceof ApiRequestError && error.status === 409)) throw error;
            update(row, { result: "changed" });
            continue;
          }
        }
        update(row, { result: "requested" });
        sent++;
      }
      if (!changed && sent === pending.length && dialog.current?.open) {
        onClose({ refresh: true, requested: requested + sent, unconfirmed: 0 });
      }
    } catch (error) {
      setFailure(failureReason(error));
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="task-editor task-distribution" aria-labelledby="distribution-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id="distribution-title">配分を確認</h2>
    {rows === undefined && <p role="status">配分を読み込み中</p>}
    {rows === null && <div role="alert">配分を読み込めませんでした。{blocked ? hint : <button onClick={() => {
      setRows(undefined); setFailure(undefined); setRevision(value => value + 1);
    }}>再試行</button>}</div>}
    {rows?.length === 0 && <p role="status">配分できるタスクはありません。</p>}
    {rows && rows.length > 0 && <>
      {shortfall && <p>今週は受け手が{shortfall.count}件分足りません。{shortfallAdvice(shortfall)}</p>}
      {!blocked && editable.length > 0 && <div className="task-spread">
        <small>{pending.length ? "設定済みの投稿先にも依頼先とタスク名・期限を通知します。引き受けるまでは担当なしです。"
          : "未割当のまま閉じられます。依頼する場合は候補を選んでください。"}</small>
        <small role="status">{pending.length} / {editable.length} 件を選択</small>
      </div>}
      {!blocked && pending.some(row => row.userId === userId) && <div className="task-actions">
        <button disabled={busy} onClick={excludeSelf}>今回の提案から自分を外す</button>
      </div>}
      <ul className="member-list distribution-list">{rows.map(row =>
        <DistributionRow key={row.task.id} row={row} members={members} busy={busy || blocked}
          onSelect={id => update(row, { userId: id, requestId: crypto.randomUUID() })} />)}
      </ul>
      {changed > 0 && <small role="status">タスクやメンバーが変わった行は外しました。</small>}
      {(failure || !canRequest) && <p role="alert">{requested ? `${requested}件を依頼しました。` : failure && "依頼を確認できませんでした。"}
        {blocked ? hint : "残りを再試行できます。"}</p>}
    </>}
    <div className="task-actions">
      <button disabled={busy} onClick={close}>閉じる</button>
      {!blocked && rows && rows.length > 0 && <button className="primary" disabled={busy || !pending.length} onClick={() => void sendRequests()}>
        {busy ? "依頼中" : failure ? "残りを依頼" : "選んだ人に依頼"}
      </button>}
    </div>
  </dialog>;
}

function DistributionRow({ row, members, busy, onSelect }: {
  row: Row; members: Member[]; busy: boolean; onSelect: (id: string | null) => void;
}) {
  const { task, userId, result, suggestion } = row;
  const dueId = `distribution-due-${task.id}`;
  const reasons = userId && userId === suggestion.userId ? suggestion.reasons : undefined;
  const reasonId = `distribution-reasons-${task.id}`;
  return <li className="task-spread">
    <span>{task.title}
      <small id={dueId}>{task.dueAt ? <time dateTime={task.dueAt}>期限 {task.dueAt}</time> : "期限なし"}</small>
    </span>
    {result === "changed" ? <small>変更あり・対象外</small>
      : result === "requested" ? <small>{members.find(person => person.id === userId)?.name}・依頼済み</small>
        : <div className="distribution-candidate">
          <select aria-label={`「${task.title}」の担当`} aria-describedby={reasons ? `${dueId} ${reasonId}` : dueId}
            value={userId ?? ""} disabled={busy} onChange={event => onSelect(event.target.value || null)}>
            <option value="">依頼しない</option>
            {members.map(person => <option key={person.id} value={person.id}>
              {person.name}{suggestion.experiencedUserIds?.includes(person.id) && "・経験あり"}</option>)}
          </select>
          {reasons && <small id={reasonId}>{reasons.map(reason => reasonLabels[reason]).join("・")}</small>}
        </div>}
  </li>;
}
