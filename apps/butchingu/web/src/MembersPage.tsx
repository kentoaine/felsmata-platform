import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { Link } from "react-router-dom";
import { approveMember, issueInvite, listInvites, removeMember, revokeInvite, setJoinApproval, type InviteLink } from "./members";
import { listGroupMembers, memberLabels, unnamedMember, type GroupMember } from "./tasks";
import type { ApprovalMode, Team } from "./teams";
import "./tasks.css";
import { PageHeader } from "./PageHeader";

const inviteDate = new Intl.DateTimeFormat("ja-JP", { dateStyle: "short", timeStyle: "short" });

export function MembersPage({ team, userId, onModeChange }: {
  team: Team; userId: string; onModeChange: (mode: ApprovalMode) => void;
}) {
  const [members, setMembers] = useState<GroupMember[] | null>();
  const [revision, setRevision] = useState(0);
  const [issued, setIssued] = useState<{ id: string; url: string | null }>();
  const [invites, setInvites] = useState<InviteLink[] | null>();
  const [inviteRevision, setInviteRevision] = useState(0);
  const url = issued?.url;
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const names = memberLabels(members ?? []);
  const owner = team.status !== "stopped" && members?.some(m => m.user_id === userId && m.role === "owner" && m.status === "active");

  useEffect(() => {
    let active = true;
    void listGroupMembers(team.id).then(({ members }) => { if (active) setMembers(members); }, () => { if (active) setMembers(null); });
    return () => { active = false; };
  }, [team.id, revision]);

  useEffect(() => {
    if (!owner) return;
    let active = true;
    void listInvites(team.id).then(rows => { if (active) setInvites(rows); }, () => { if (active) setInvites(null); });
    return () => { active = false; };
  }, [owner, team.id, inviteRevision]);

  function reloadInvites() {
    setInvites(undefined);
    setInviteRevision(value => value + 1);
  }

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
    setIssued(link);
    reloadInvites();
    setCopied(false);
    if (!link.url) setError("このサイトでは招待リンクを表示できません。");
  }

  async function revoke(id: string) {
    await revokeInvite(team.id, id);
    if (issued?.id === id) setIssued(undefined);
    reloadInvites();
  }

  return <main className="content task-page">
    <PageHeader title="メンバー" Icon={Users}>
      {owner && !url && <button className="primary" disabled={busy} onClick={() => void change(issue)}>招待リンクを作る</button>}
    </PageHeader>
    {owner && <p className="page-note">{members?.length === 1 && "まだあなただけです。"}
      招待された人は、iPhone の FELSMATA を同じアカウント（Google か Apple）で一度使ってから参加します。</p>}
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
        <button onClick={() => { setIssued(undefined); setError(""); }}>閉じる</button>
      </div>
    </section>}
    {owner && <section className="other-tasks">
      <h2>有効な招待リンク</h2>
      <p>新しいリンクを作ると、以前の有効なリンクは自動で取り消されます。</p>
      {invites === undefined ? <p role="status">招待リンクを読み込み中</p>
        : invites === null ? <div role="alert">招待リンクを読み込めませんでした。<button onClick={reloadInvites}>再試行</button></div>
        : invites.length === 0 ? <p>有効な招待リンクはありません。</p>
        : <ul className="member-list">{invites.map(link => <li key={link.id} className="task-spread">
          <span>作成日時 <time dateTime={link.created_at}>{inviteDate.format(new Date(link.created_at))}</time></span>
          <span>期限 <time dateTime={link.expires_at}>{inviteDate.format(new Date(link.expires_at))}</time></span>
          <button disabled={busy} onClick={() => void change(() => revoke(link.id))}>取り消す</button>
        </li>)}</ul>}
    </section>}
    {error && <p role="alert">{error}</p>}
    {members === undefined ? <p role="status">メンバーを読み込み中</p>
      : members === null ? <div role="alert">メンバーを読み込めませんでした。<button onClick={reload}>再試行</button></div>
      : <ul className="member-list">{members.map(member => {
        const name = names.get(member.user_id) ?? unnamedMember;
        return <li key={member.user_id} className="task-spread">
          {member.status === "pending" ? <span>{name}</span>
            : <Link to={`/t/${encodeURIComponent(team.id)}/members/${encodeURIComponent(member.user_id)}`}>
              {member.user_id === userId ? "あなた" : name}</Link>}
          <div className="task-actions"><small>{member.status === "pending" ? "承認待ち" : "参加中"}</small>
            {owner && member.user_id !== userId && <>
              {member.status === "pending" && <button disabled={busy} onClick={() => void change(() => updateMember(member.user_id, true))}>承認</button>}
              <button disabled={busy} onClick={() => void change(() => updateMember(member.user_id, false))}>外す</button>
            </>}
          </div>
        </li>;
      })}</ul>}
  </main>;
}
