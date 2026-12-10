import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { inviteStorageKey } from "./InviteEntry";
import { acceptInvite } from "./members";
import type { ListTeams, Team } from "./teams";

const messages = {
  pending: "owner の承認を待っています。",
  invite_expired: "招待リンクの期限が切れています。新しいリンクを依頼してください。",
  invite_revoked: "招待リンクは取り消されました。新しいリンクを依頼してください。",
  invalid: "招待リンクが無効です。リンクを確認してください。",
};

export function JoinPage({ teams, listTeams, onJoined }: {
  teams: readonly Team[]; listTeams: ListTeams; onJoined: (teams: readonly Team[]) => void;
}) {
  const navigate = useNavigate();
  const token = useRef<string | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const saved = sessionStorage.getItem(inviteStorageKey);
    sessionStorage.removeItem(inviteStorageKey);
    if (saved) token.current = saved;
    if (!token.current) setMessage(messages.invalid);
  }, []);
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState(false);
  const [choices, setChoices] = useState<readonly Team[]>([]);
  async function openTeam() {
    const updated = await listTeams();
    const added = updated.filter(team => !teams.some(previous => previous.id === team.id));
    const candidates = added.length ? added : updated;
    const [onlyTeam] = candidates;
    onJoined(updated);
    if (candidates.length === 1 && onlyTeam) {
      void navigate(`/t/${encodeURIComponent(onlyTeam.id)}/tasks`, { replace: true });
    } else {
      setChoices(candidates);
      setMessage(candidates.length ? "参加しました。チームを選んでください。" : "参加先のチームが見つかりませんでした。");
    }
  }
  async function join() {
    setBusy(true);
    setMessage("");
    let accepted = joined;
    try {
      if (!accepted) {
        const invite = token.current;
        token.current = null;
        if (!invite) { setMessage(messages.invalid); return; }
        const status = await acceptInvite(invite);
        if (status !== "active") { setMessage(messages[status]); return; }
        accepted = true;
        setJoined(true);
      }
      await openTeam();
    } catch {
      setMessage(accepted ? "参加しました。チーム一覧を読み込めませんでした。" : "参加できませんでした。招待リンクをもう一度開いてください。");
    } finally {
      setBusy(false);
    }
  }

  return <main className="login"><section className="login-card">
    <h1>チームに参加</h1>
    {message ? <p role="status">{message}</p> : <p>参加すると、このチームのタスクが見えます。睡眠時間や心拍などの数値、通話の内容は見えません。</p>}
    {!message && <button disabled={busy} onClick={() => void join()}>参加する</button>}
    {message && joined && !choices.length && <button disabled={busy} onClick={() => void join()}>チーム一覧を読み直す</button>}
    {choices.map(team => <Link key={team.id} to={`/t/${encodeURIComponent(team.id)}/tasks`} replace>{team.name}</Link>)}
  </section></main>;
}
