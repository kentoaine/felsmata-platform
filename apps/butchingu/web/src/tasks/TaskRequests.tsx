import type { Member } from "../teams/members";
import type { RequestReply, Task, TaskRequest, TaskType } from "./tasks";

interface Props {
  tasks: Task[];
  requests: ReadonlyMap<string, TaskRequest>;
  members: Member[];
  types: TaskType[];
  userId: string;
  busy: boolean;
  onReply: (request: TaskRequest, status: RequestReply) => void;
}

export function TaskRequests({ tasks, requests, members, types, userId, busy, onReply }: Props) {
  const names = new Map(members.map(member => [member.id, member.name]));
  const rows = tasks.flatMap(task => {
    const request = requests.get(task.id);
    if (!request || !names.has(request.requestedBy) || !names.has(request.userId)) return [];
    const incoming = request.userId === userId;
    if (!incoming && request.requestedBy !== userId) return [];
    const detail = !incoming ? `${names.get(request.userId)}の返答待ち`
      : request.requestedBy === userId ? "自分への依頼" : `${names.get(request.requestedBy)}からの依頼`;
    return [{ task, request, incoming, detail }];
  }).sort((a, b) => Number(b.incoming) - Number(a.incoming));
  if (!rows.length) return null;
  const titles = new Map<string, number>();
  for (const { task } of rows) titles.set(task.title, (titles.get(task.title) ?? 0) + 1);
  const typeNames = new Map(types.map(type => [type.id, type.name]));
  function label(task: Task) {
    if (titles.get(task.title) === 1) return task.title;
    return [task.title, typeNames.get(task.typeId), task.startAt ? "開始 " + task.startAt : "開始日なし"].filter(Boolean).join(" · ");
  }

  return <section className="task-requests" aria-labelledby="task-requests-title" aria-busy={busy}>
    <header className="task-spread">
      <h2 id="task-requests-title">タスクの依頼</h2>
      <small>Slack での返答も反映します。{rows.some(row => row.incoming) && "見送るときに理由はいりません。"}</small>
    </header>
    <ul className="member-list">{rows.map(({ task, request, incoming, detail }) =>
      <li key={request.id} className="task-spread" aria-labelledby={`request-${request.id}`}>
        <span>
          <strong id={`request-${request.id}`}>{label(task)}</strong>
          <small>{detail} · {task.dueAt ? <time dateTime={task.dueAt}>期限 {task.dueAt}</time> : "期限なし"}</small>
        </span>
        <div className="task-actions" role="group" aria-labelledby={`request-${request.id}`}>
          {incoming && <>
            <button disabled={busy} onClick={() => onReply(request, "accepted")}>引き受ける</button>
            <button disabled={busy} onClick={() => onReply(request, "declined")}>今回は見送る</button>
          </>}
          {request.requestedBy === userId &&
            <button disabled={busy} onClick={() => onReply(request, "withdrawn")}>依頼を撤回</button>}
        </div>
      </li>)}
    </ul>
  </section>;
}
