import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { Link } from "react-router-dom";
import { labels } from "./connectors";
import { useDayRefresh } from "./dayRefresh";
import { getNotice, saveNotice, type Notice } from "./notices";
import { PageHeader } from "./PageHeader";
import type { Team } from "./teams";
import "./notice.css";

const title = "コンディションが低い日にチームへ知らせる";

function Destinations({ notice }: { notice: Notice }) {
  return <ul className="notice-destinations" aria-label="投稿先">
    {notice.destinations.map(row => <li key={row.provider}>
      <strong>{labels[row.provider]}</strong>
      <span>{row.provider !== "line" && <><bdi>{row.workspace_name}</bdi> / #</>}<bdi>{row.channel_name}</bdi></span>
    </li>)}
  </ul>;
}

export function NoticeCard({ groupId }: { groupId: string }) {
  const [notice, setNotice] = useState<Notice | null>();
  const [attempt, setAttempt] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const tick = useDayRefresh(!busy);

  useEffect(() => {
    let active = true;
    setNotice(undefined);
    closeReview();
    setChanged(false);
    void getNotice(groupId).then(current => {
      if (active) setNotice(current);
    }, () => { if (active) setNotice(null); });
    return () => { active = false; };
  }, [groupId, attempt, tick]);

  function closeReview() {
    setReviewing(false);
    setAgreed(false);
  }

  async function save(confirmed: Notice | null) {
    if (busy || (confirmed && !agreed)) return;
    setBusy(true);
    try {
      const result = await saveNotice(groupId, confirmed);
      setNotice(result.current);
      setChanged(result.changed);
    } catch {
      setNotice(null);
    } finally {
      closeReview();
      setBusy(false);
    }
  }

  if (!notice) return <section className="other-tasks"><h2>{title}</h2>
    {notice === undefined ? <p role="status">通知設定を読み込み中</p> : <div className="task-spread">
      <p role="status">通知設定を確認できませんでした。</p>
      <div className="task-actions"><button onClick={() => setAttempt(n => n + 1)}>通知設定を読み直す</button></div>
    </div>}
  </section>;

  const enabled = notice.status === "enabled";
  const ready = notice.destinations.length > 0 && notice.scope !== "hidden";
  const stale = changed || notice.status === "destination_changed" || notice.status === "consent_required";
  const scope = notice.scope === "axes" ? "総合・睡眠・予定" : "総合";
  return <section className="other-tasks notice-card" aria-labelledby="notice-title">
    <header className="task-spread">
      <h2 id="notice-title">{title}</h2>
      <button role="switch" aria-labelledby="notice-title" aria-checked={enabled}
        disabled={busy || reviewing || (!enabled && !ready)}
        onClick={() => enabled ? void save(null) : setReviewing(true)}>
        {enabled ? "オン" : "オフ"}<span aria-hidden="true" />
      </button>
    </header>
    <small>会議の辞退の連絡ではありません。辞退の文面は、会議の「無理ぽ」から自分で作って送れます。</small>
    {stale && <p role="status">{changed ? "確認中に投稿先、表示名、共有設定のいずれかが変わりました。"
      : notice.status === "destination_changed" ? "投稿先が変わったため、通知を止めています。"
        : "通知を再開するには、もう一度確認が必要です。"}</p>}
    {!notice.destinations.length && <p>投稿先が設定されていません。<Link to={`/t/${encodeURIComponent(groupId)}/connectors`}>コネクタを確認</Link></p>}
    {notice.scope === "hidden" && <p>通知するには、このチームにコンディションの段階を共有してください。<Link to={`/t/${encodeURIComponent(groupId)}/share`}>共有範囲を選ぶ</Link></p>}
    {ready && <Destinations notice={notice} />}
    {ready && (enabled || reviewing) && <>
      <div className="share-consent">
        <h3>自動で投稿する文面</h3>
        <p>{notice.preview}</p>
        <small>Jevが許可した日に、各投稿先に1回まで。オフにしても投稿済みの通知は残ります。</small>
      </div>
      {!enabled && <label className="notice-consent">
        <input type="checkbox" disabled={busy} checked={agreed} onChange={event => setAgreed(event.target.checked)} />
        <span>判定のため、{scope}の段階を外部AIのJevに送ることに同意します（今日の段階と直前7日間の中央値）。</span>
      </label>}
      <small>通知とJevへの送信の同意は180日間有効です。オフにすると両方を取り消します。</small>
    </>}
    {reviewing ? <div className="task-actions">
      <button disabled={busy} onClick={closeReview}>やめる</button>
      <button className="primary" disabled={!agreed || busy} onClick={() => void save(notice)}>この内容で知らせる</button>
    </div> : !enabled && stale && <div className="task-actions">
      {notice.status !== "off" && <button disabled={busy} onClick={() => void save(null)}>同意を取り消す</button>}
      {ready && <button disabled={busy} onClick={() => setReviewing(true)}>もう一度確かめる</button>}
    </div>}
  </section>;
}

export function NoticesPage({ team }: { team: Team }) {
  return <main className="content task-page">
    <PageHeader title="通知" Icon={Bell} />
    {team.status === "stopped" ? <p role="status">停止中のチームでは通知を変えられません。</p> : <NoticeCard groupId={team.id} />}
  </main>;
}
