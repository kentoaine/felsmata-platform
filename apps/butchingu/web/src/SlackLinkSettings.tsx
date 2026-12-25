import { useLayoutEffect, useRef, useState } from "react";
import { ApiRequestError } from "./api";
import { connectors, type SlackLinkAction } from "./connectors";
import { takeSlackLink } from "./slack-link";
import type { Team } from "./teams";

type Status = "unknown" | "linked" | "unlinked" | "invalid";

export function SlackLinkSettings({ team, userId }: { team: Team; userId: string }) {
  const [status, setStatus] = useState<Status>("unknown");
  const [action, setAction] = useState<SlackLinkAction>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const stopped = team.status === "stopped";
  useLayoutEffect(() => {
    const code = takeSlackLink(team.id, userId);
    if (stopped) setAction(current => current?.kind === "link" ? undefined : current);
    else if (code === null) setStatus("invalid");
    else if (code) setAction({ kind: "link", code });
  }, [team.id, stopped, userId]);

  async function confirm() {
    if (!action || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await connectors.updateSlackLink(team.id, userId, action);
      setStatus(action.kind === "link" ? "linked" : "unlinked");
      setAction(undefined);
    } catch (error) {
      if (action.kind === "link" && error instanceof ApiRequestError && [400, 409, 410].includes(error.status)) {
        setAction(undefined);
        setStatus("invalid");
      } else {
        setError("本人連携の変更を確認できませんでした。もう一度お試しください。");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <section className="other-tasks slack-link" aria-labelledby="slack-link-heading">
    <h2 id="slack-link-heading">Slack の本人連携</h2>
    {action ? <>
      {action.kind === "link" ? <>
        <strong>Slack のアカウントとつなぎますか？</strong>
        <p>「{team.name}」の依頼や会議に Slack から返答できます。自分で Slack から開いたリンクか確認してください。</p>
      </> : <p>「{team.name}」であなたの本人連携を解除しますか？ チームの投稿先は変わりません。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="task-actions">
        <button disabled={busy} onClick={() => { setAction(undefined); setError(""); }}>やめる</button>
        <button disabled={busy} onClick={() => void confirm()}>{action.kind === "link" ? "Slack とつなぐ" : "解除する"}</button>
      </div>
    </> : <>
      {status === "unknown" && <small>{stopped ? "停止中のチームでは Slack と新しく連携できません。"
        : "Slack の投稿先で /butchingu を実行すると、本人連携を確認できます。"}</small>}
      {status === "linked" && <p role="status">Slack とつなぎました。Slack に戻り、もう一度操作してください。</p>}
      {status === "unlinked" && <p role="status">Slack の本人連携を解除しました。</p>}
      {status === "invalid" && <p role="alert">このリンクは使えません。Slack でもう一度ボタンを押してください。</p>}
      {status !== "unlinked" && <div className="task-actions">
        <button onClick={() => setAction({ kind: "unlink" })}>Slack の本人連携を解除</button>
      </div>}
    </>}
  </section>;
}
