import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { inviteStorageKey } from "./InviteEntry";
import { acceptInvite, displayNameLimit, inviteFailure, previewInvite, setDisplayName } from "./members";
import type { ListTeams, Team } from "./teams";

const messages = {
  pending: "owner の承認を待っています。承認されたら、「共有範囲」でこのチームでの名前を付けられます。",
  invite_expired: "招待リンクの期限が切れています。新しいリンクを依頼してください。",
  invite_revoked: "招待リンクは取り消されました。新しいリンクを依頼してください。",
  app_required: "このアカウントでは FELSMATA アプリの利用が見つかりません。iPhone アプリと同じアカウント（Google か Apple）でログインしているか確かめてください。",
  invalid: "招待リンクが無効です。リンクを確認してください。",
};

export function JoinPage({ teams, listTeams, onJoined }: {
  teams: readonly Team[]; listTeams: ListTeams; onJoined: (teams: readonly Team[]) => void;
}) {
  const navigate = useNavigate();
  const [token] = useState(() => sessionStorage.getItem(inviteStorageKey));
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [name, setName] = useState("");
  const [displayName, setDisplayNameDraft] = useState("");
  const chosenName = displayName.trim();
  const nameTooLong = [...chosenName].length > displayNameLimit;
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
      if (chosenName && !await setDisplayName(onlyTeam.id, chosenName).then(() => true, () => false)) {
        setChoices(candidates);
        setMessage("参加しました。名前を保存できませんでした。「共有範囲」で付けられます。");
        return;
      }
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
    {showInvite && !notice && <label className="join-name">このチームでの名前（任意・{displayNameLimit}字まで）
      <input value={displayName} aria-invalid={nameTooLong} disabled={busy} onChange={event => setDisplayNameDraft(event.target.value)} />
      <small>チームのメンバーに見えます。空なら番号で表示します。あとから「共有範囲」で変えられます。</small>
    </label>}
    {nameTooLong && <small role="alert">{displayNameLimit}字以内で入力してください。</small>}
    {showInvite &&
      <button disabled={busy || !!notice || nameTooLong} onClick={() => void join()}>参加する</button>}
    {message && joined && !choices.length && <button disabled={busy} onClick={() => void join()}>チーム一覧を読み直す</button>}
    {choices.map(team => <Link key={team.id} to={`/t/${encodeURIComponent(team.id)}/tasks`} replace>{team.name}</Link>)}
  </section></main>;
}
