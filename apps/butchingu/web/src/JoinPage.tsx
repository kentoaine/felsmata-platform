import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { inviteStorageKey } from "./InviteEntry";
import { acceptInvite, inviteFailure, previewInvite } from "./members";
import type { ListTeams, Team } from "./teams";

const messages = {
  pending: "owner の承認を待っています。",
  invite_expired: "招待リンクの期限が切れています。新しいリンクを依頼してください。",
  invite_revoked: "招待リンクは取り消されました。新しいリンクを依頼してください。",
  app_required: "このアカウントでは FELSMATA アプリの利用が見つかりません。iPhone アプリと同じ Google アカウントでログインしているか確かめてください。Apple でログインしている場合は、アプリの設定から Google を連携してください。",
  invalid: "招待リンクが無効です。リンクを確認してください。",
};

export function JoinPage({ teams, listTeams, onJoined }: {
  teams: readonly Team[]; listTeams: ListTeams; onJoined: (teams: readonly Team[]) => void;
}) {
  const navigate = useNavigate();
  const [token] = useState(() => sessionStorage.getItem(inviteStorageKey));
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [name, setName] = useState("");
  const [notice, setNotice] = useState<keyof typeof messages>();
  const [message, setMessage] = useState("");
  useEffect(() => {
    sessionStorage.removeItem(inviteStorageKey);
  }, []);
  useEffect(() => {
    if (!token) { setNotice("invalid"); return; }
    let active = true;
    void previewInvite(token).then(result => { if (active) setName(result.name); }, async error => {
      const failure = await inviteFailure(error);
      if (!active) return;
      if (failure) {
        setNotice(failure);
      } else {
        setMessage("招待を確認できませんでした。もう一度お試しください。");
      }
    });
    return () => { active = false; };
  }, [token, previewAttempt]);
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
        if (!token || !name || notice) return;
        const { status } = await acceptInvite(token);
        if (status === "pending") { setNotice(status); return; }
        accepted = true;
        setJoined(true);
      }
      await openTeam();
    } catch (error) {
      const failure = accepted ? undefined : await inviteFailure(error);
      if (failure) {
        setNotice(failure);
      } else {
        setMessage(accepted ? "参加しました。チーム一覧を読み込めませんでした。" : "参加できませんでした。もう一度お試しください。");
      }
    } finally {
      setBusy(false);
    }
  }

  const showInvite = name && !joined && (!notice || notice === "app_required");
  return <main className="login"><section className="login-card">
    <h1>{showInvite ? `${name} に参加します` : "チームに参加"}</h1>
    {showInvite && <p>参加すると、このチームのタスクが見えます。睡眠時間や心拍などの数値、通話の内容は見えません。</p>}
    {notice ? <p role="status">{messages[notice]}</p> : message ? <p role="status">{message}</p>
      : !name && <p role="status">招待を確認しています。</p>}
    {message && !name && <button onClick={() => { setMessage(""); setPreviewAttempt(value => value + 1); }}>再試行</button>}
    {showInvite &&
      <button disabled={busy || !!notice} onClick={() => void join()}>参加する</button>}
    {message && joined && !choices.length && <button disabled={busy} onClick={() => void join()}>チーム一覧を読み直す</button>}
    {choices.map(team => <Link key={team.id} to={`/t/${encodeURIComponent(team.id)}/tasks`} replace>{team.name}</Link>)}
  </section></main>;
}
