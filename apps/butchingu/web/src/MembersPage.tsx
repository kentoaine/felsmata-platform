import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { approveMember, issueInvite, listMembers, removeMember, setJoinApproval, type GroupMember } from "./members";
import { memberName } from "./tasks";
import type { ApprovalMode, Team } from "./teams";
import "./tasks.css";

export function MembersPage({ team, userId, onModeChange }: {
  team: Team; userId: string; onModeChange: (mode: ApprovalMode) => void;
}) {
  const [members, setMembers] = useState<GroupMember[] | null>();
  const [revision, setRevision] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const owner = team.status !== "stopped" && members?.some(m => m.user_id === userId && m.role === "owner" && m.status === "active");

  useEffect(() => {
    let active = true;
    void listMembers(team.id).then(rows => { if (active) setMembers(rows); }, () => { if (active) setMembers(null); });
    return () => { active = false; };
  }, [team.id, revision]);

  async function change(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError("操作を完了できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  function reload() {
    setMembers(undefined);
    setRevision(value => value + 1);
  }
  async function updateMember(id: string, approve: boolean) {
    if (approve) await approveMember(team.id, id);
    else await removeMember(team.id, id);
    reload();
  }
  async function issue() {
    const link = await issueInvite(team.id);
    setUrl(link);
    setCopied(false);
    if (!link) setError("このサイトでは招待リンクを表示できません。");
  }

  return <main className="content task-page">
    <header className="task-spread"><h1><Users aria-hidden="true" />メンバー</h1>
      {owner && !url && <button className="primary" disabled={busy} onClick={() => void change(issue)}>招待リンクを作る</button>}
    </header>
    {owner && <label><input type="checkbox" checked={team.join_approval === "required"} disabled={busy}
      onChange={event => {
        const mode = event.target.checked ? "required" : "none";
        void change(async () => { await setJoinApproval(team.id, mode); onModeChange(mode); });
      }} />参加に承認を求める</label>}
    {owner && url && <section className="other-tasks">
      <label className="task-fields">招待リンク<input readOnly value={url} /></label>
      <div className="task-actions">
        <button disabled={busy} onClick={() => void change(async () => { await navigator.clipboard.writeText(url); setCopied(true); })}>
          {copied ? "コピーしました" : "コピー"}
        </button>
        <button onClick={() => { setUrl(null); setError(""); }}>閉じる</button>
      </div>
    </section>}
    {error && <p role="alert">{error}</p>}
    {members === undefined ? <p role="status">メンバーを読み込み中</p>
      : members === null ? <div role="alert">メンバーを読み込めませんでした。<button onClick={reload}>再試行</button></div>
      : <ul className="member-list">{members.map(member => <li key={member.user_id} className="task-spread">
        <span>{member.user_id === userId ? "あなた" : memberName(member.user_id)}</span>
        <div className="task-actions"><small>{member.status === "pending" ? "承認待ち" : "参加中"}</small>
          {owner && member.user_id !== userId && <>
            {member.status === "pending" && <button disabled={busy} onClick={() => void change(() => updateMember(member.user_id, true))}>承認</button>}
            <button disabled={busy} onClick={() => void change(() => updateMember(member.user_id, false))}>外す</button>
          </>}
        </div>
      </li>)}</ul>}
  </main>;
}
