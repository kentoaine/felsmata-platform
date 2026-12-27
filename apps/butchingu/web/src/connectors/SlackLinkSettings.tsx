import { useEffect, useState } from "react";
import { apiErrorCode, ApiRequestError } from "../api";
import { connectors, type SlackCode } from "./connectors";
import type { Team } from "../teams/teams";

type Status = "unknown" | "unlinked" | "linked" | "confirm" | "removed" | "expired" | (SlackCode & { checked?: boolean });

function CopyCommand({ issued }: { issued: SlackCode }) {
  const [copy, setCopy] = useState<"done" | "failed">();
  async function copyCommand() {
    if (Date.parse(issued.expires_at) <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(`/butchingu link ${issued.code}`);
      setCopy("done");
    } catch {
      setCopy("failed");
    }
  }
  return <>
    <button onClick={() => void copyCommand()}>コマンドをコピー</button>
    {copy === "done" && <small role="status">コピーしました。</small>}
    {copy === "failed" && <small role="alert">コピーできませんでした。コマンドを選択してコピーしてください。</small>}
  </>;
}

export function SlackLinkSettings({ team, userId }: { team: Team; userId: string }) {
  const [status, setStatus] = useState<Status>("unknown");
  const [pending, setPending] = useState<"checking" | "saving" | undefined>("checking");
  const [error, setError] = useState("");
  const stopped = team.status === "stopped";
  const busy = pending !== undefined;
  const issued = typeof status === "object" ? status : undefined;
  const canIssue = !stopped && (status === "unlinked" || status === "removed" || status === "expired");
  useEffect(() => {
    if (pending !== "checking") return;
    let active = true;
    void connectors.getSlackLink(team.id, userId).then(({ linked }) => {
      if (!active) return;
      setStatus(current => {
        if (linked) return "linked";
        if (typeof current === "object") return { ...current, checked: true };
        return current === "expired" ? current : "unlinked";
      });
      setPending(undefined);
    }, () => {
      if (!active) return;
      setError("いまは確認できません。");
      setPending(undefined);
    });
    return () => { active = false; };
  }, [team.id, userId, pending]);

  useEffect(() => {
    if (typeof status !== "object") return;
    const expires = Date.parse(status.expires_at);
    const expire = () => setStatus(current => current === status ? "expired" : current);
    const checkExpiry = () => { if (Date.now() >= expires) expire(); };
    const timer = setTimeout(expire, Math.max(0, expires - Date.now()));
    document.addEventListener("visibilitychange", checkExpiry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkExpiry);
    };
  }, [status]);

  async function save() {
    if (busy || (!canIssue && status !== "confirm")) return;
    setPending("saving");
    setError("");
    try {
      if (status === "confirm") {
        await connectors.unlinkSlack(team.id, userId);
        setStatus("removed");
      } else {
        const issued = await connectors.issueSlackCode(team.id, userId);
        setStatus(Date.parse(issued.expires_at) > Date.now() ? issued : "expired");
      }
    } catch (error) {
      const code = error instanceof ApiRequestError && error.status === 409 ? await apiErrorCode(error) : null;
      if (code === "slack_already_linked") {
        setStatus("unknown");
        setPending("checking");
        return;
      }
      setError(code === "slack_not_connected" ? "このチームでは Slack を利用できません。投稿先の接続を確認してください。"
        : status === "confirm" ? "解除できませんでした。もう一度お試しください。" : "連携コードを発行できませんでした。もう一度お試しください。");
    }
    setPending(undefined);
  }

  return <section className="other-tasks slack-link" aria-labelledby="slack-link-heading" aria-busy={busy}>
    <h2 id="slack-link-heading">Slack の本人連携</h2>
    {pending === "checking" && <p role="status">連携を確認中</p>}
    {error && <p role="alert">{error}</p>}
    {status === "confirm" ? <>
      <p>「{team.name}」であなたの本人連携を解除しますか？ チームの投稿先は変わりません。</p>
      <div className="task-actions">
        <button disabled={busy} onClick={() => { setStatus("linked"); setError(""); }}>やめる</button>
        <button disabled={busy} onClick={() => void save()}>解除する</button>
      </div>
    </> : status === "linked" ? <>
      <p role="status">Slack とつながっています</p>
      <div className="task-actions">
        <button onClick={() => setStatus("confirm")}>Slack の本人連携を解除</button>
      </div>
    </> : <>
      {status === "removed" && <p role="status">Slack の本人連携を解除しました。</p>}
      {status === "expired" && <p role="status">コードの有効期限が切れました。連携コードを出し直してください。</p>}
      {issued && <>
        <p>Slack で次のコマンドを実行してください。コードは10分間有効です。</p>
        <code translate="no">/butchingu link <strong>{issued.code}</strong></code>
        <small>自分で発行したコードだけを使い、ほかの人には渡さないでください。</small>
        {issued.checked && !busy && !error && <small role="status">まだ連携されていません。</small>}
      </>}
      {status !== "unknown" && stopped && <small>停止中のチームでは Slack と新しく連携できません。</small>}
      {!stopped && (status === "unlinked" || status === "removed") && <p>「{team.name}」の依頼や会議に Slack から返答できます。</p>}
      <div className="task-actions">
        {issued && <CopyCommand issued={issued} />}
        {canIssue && <button className="primary" disabled={busy} onClick={() => void save()}>
          {status === "expired" ? "連携コードを出し直す" : "連携コードを出す"}</button>}
        {(!busy || status !== "unknown") && <button className={issued ? "primary" : undefined}
          disabled={busy} onClick={() => { setError(""); setPending("checking"); }}>連携を確かめる</button>}
      </div>
    </>}
  </section>;
}
