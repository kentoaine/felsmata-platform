import { useEffect, useState } from "react";
import { Lock, Settings } from "lucide-react";
import { levelLabels } from "../conditions/conditions";
import { tokyo } from "../day";
import { useDayRefresh } from "../dayRefresh";
import { MuripoConsentSettings } from "../muripo/MuripoConsent";
import { muripoApi, type MuripoApi } from "../muripo/muripo";
import { loadMyCondition as defaultLoadMyCondition, type LoadMyCondition, type MyCondition } from "../conditions/myCondition";
import { NoticeCard } from "../notices/NoticeCard";
import { SlackLinkSettings } from "../connectors/SlackLinkSettings";
import { currentPolicyVersion, policyTexts } from "./sharePolicy";
import {
  getShare as defaultGetShare, hideAllShares as defaultHideAllShares, listShares as defaultListShares,
  saveShare as defaultSaveShare, shareFailure, type Share, type ShareScope, type TeamShare,
} from "./shares";
import type { Team } from "../teams/teams";

const confirmedDate = new Intl.DateTimeFormat("ja-JP", { ...tokyo, dateStyle: "medium", timeStyle: "short" });
const scopeLabels: Record<ShareScope, string> = { hidden: "非公開", overall: "総合の段階だけ", axes: "軸の段階も" };
const scopeNotes = {
  hidden: "あなたのコンディションは誰にも見えません。",
  overall: "「余裕あり」「いつもどおり」「余裕は少なめ」のどれかと、更新時刻。",
};

export interface SettingsApi {
  getShare: typeof defaultGetShare;
  saveShare: typeof defaultSaveShare;
  listShares: typeof defaultListShares;
  hideAllShares: typeof defaultHideAllShares;
  loadMyCondition: LoadMyCondition;
  muripo: Pick<MuripoApi, "consents" | "setConsent">;
}
export const settingsApi: SettingsApi = {
  getShare: defaultGetShare, saveShare: defaultSaveShare, listShares: defaultListShares,
  hideAllShares: defaultHideAllShares, loadMyCondition: defaultLoadMyCondition, muripo: muripoApi,
};

type Failure = "failed" | "not_ready" | "scope_not_allowed";
const failureText: Record<Failure, string> = {
  failed: "保存できませんでした。もう一度お試しください。",
  not_ready: "共有の同意文は準備中です。準備ができるまで、共有は始められません。",
  scope_not_allowed: "この範囲は、いまの同意文では選べません。",
};

function ShareCard({ team, api, onChanged }: { team: Team; api: SettingsApi; onChanged: () => void }) {
  const [share, setShare] = useState<Share | null>();
  const [revision, setRevision] = useState(0);
  const [choice, setChoice] = useState<"hidden" | "overall">("hidden");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [saved, setSaved] = useState(false);
  const stopped = team.status === "stopped";
  useEffect(() => {
    if (stopped) return;
    let active = true;
    void api.getShare(team.id).then(result => {
      if (!active) return;
      setShare(result);
      setChoice(result.scope === "hidden" ? "hidden" : "overall");
    }, () => { if (active) setShare(null); });
    return () => { active = false; };
  }, [api, team.id, revision, stopped]);

  const text = policyTexts[currentPolicyVersion];
  const needsConsent = choice === "overall" && !(share?.scope === "overall" && share.consent_current);
  const changed = share ? choice !== share.scope || needsConsent : false;
  async function save() {
    setBusy(true);
    setFailure(undefined);
    setSaved(false);
    try {
      await api.saveShare(team.id, choice === "hidden" ? "hidden" : { scope: "overall", policyVersion: currentPolicyVersion });
      setAgreed(false);
      setSaved(true);
      setShare(undefined);
      setRevision(value => value + 1);
      onChanged();
    } catch (error) {
      const reason = await shareFailure(error);
      setFailure(reason === "consent_version_not_approved" ? "not_ready" : reason === "share_scope_not_allowed" ? "scope_not_allowed" : "failed");
    } finally {
      setBusy(false);
    }
  }
  if (stopped) return <section className="other-tasks"><h2>{team.name}</h2><p role="status">停止中のチームでは共有を変えられません。</p></section>;
  if (share === undefined) return <section className="other-tasks"><h2>{team.name}</h2><p role="status">共有の設定を読み込み中</p></section>;
  if (share === null) return <section className="other-tasks"><h2>{team.name}</h2>
    <div role="alert">共有の設定を読み込めませんでした。<button onClick={() => { setShare(undefined); setRevision(value => value + 1); }}>再試行</button></div>
  </section>;
  return <section className="other-tasks" aria-labelledby="share-team">
    <h2 id="share-team">{team.name}</h2>
    {share.scope !== "hidden" && !share.consent_current && <p role="status">同意文が新しくなりました。続けて共有するには、もう一度同意してください。</p>}
    <fieldset className="task-choices share-options" disabled={busy}><legend>このチームに見えるもの</legend>
      {(["hidden", "overall"] as const).map(value => <label key={value}>
        <input name="share" type="radio" checked={choice === value} onChange={() => { setChoice(value); setSaved(false); setFailure(undefined); setAgreed(false); }} />
        <span><strong>{scopeLabels[value]}</strong><br /><small>{scopeNotes[value]}</small></span>
      </label>)}
    </fieldset>
    {share.scope === "axes" && <small>いまは軸の段階も見える設定です。保存すると、この版では見せる範囲が上の選択になります。</small>}
    {needsConsent && <div className="share-consent">
      <p>{text}</p>
      <label><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} />上の内容に同意します</label>
    </div>}
    <small>見えないもの: 点数、睡眠時間や心拍などの測った値、理由。</small>
    {share.scope === "overall" && share.consent_current && share.policy_version && policyTexts[share.policy_version] && <details>
      <summary>同意した内容</summary>
      <p>{policyTexts[share.policy_version]}</p>
      {share.confirmed_at && <small>同意した日時 <time dateTime={share.confirmed_at}>{confirmedDate.format(new Date(share.confirmed_at))}</time></small>}
    </details>}
    {failure && <p role="alert">{failureText[failure]}</p>}
    {saved && <p role="status">保存しました</p>}
    <div className="task-actions">
      <button className="primary" disabled={busy || !changed || (needsConsent && !agreed)} onClick={() => void save()}>保存</button>
    </div>
  </section>;
}

function OtherTeams({ teams, current, shares }: { teams: readonly Team[]; current: string; shares: TeamShare[] | null | undefined }) {
  const others = teams.filter(team => team.id !== current);
  if (!others.length) return null;
  return <section className="other-tasks"><h2>ほかのチーム</h2><small>範囲はチームごとに別です。</small>
    {shares === undefined ? <p role="status">読み込み中</p>
      : shares === null ? <p role="alert">ほかのチームの範囲を読み込めませんでした。</p>
        : <ul className="member-list">{others.map(team => {
          const row = shares.find(share => share.group_id === team.id);
          const scope = row?.scope ?? "hidden";
          return <li key={team.id} className="task-spread"><span>{team.name}</span>
            <small>{scope !== "hidden" && !row?.consent_current ? "もう一度同意が必要（いまは見えていません）" : scopeLabels[scope]}</small></li>;
        })}</ul>}
  </section>;
}

function HideAll({ api, onDone }: { api: SettingsApi; onDone: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"done" | "failed">();
  async function hide() {
    setBusy(true);
    setState(undefined);
    try {
      await api.hideAllShares();
      setConfirming(false);
      setState("done");
      onDone();
    } catch {
      setState("failed");
    } finally {
      setBusy(false);
    }
  }
  return <section className="other-tasks"><h2>取り消し</h2>
    <p>すべてのチームで、1回の操作で非公開に戻せます。</p>
    {confirming ? <>
      <p role="alertdialog" aria-label="すべて非公開にする確認">すべてのチームで、あなたのコンディションが見えなくなります。連携先に投稿済みのお知らせは消えません。</p>
      <div className="task-actions">
        <button disabled={busy} onClick={() => setConfirming(false)}>やめる</button>
        <button className="primary" disabled={busy} onClick={() => void hide()}>非公開にする</button>
      </div>
    </> : <div className="task-actions"><button onClick={() => { setConfirming(true); setState(undefined); }}><Lock aria-hidden="true" />すべて非公開にする</button></div>}
    {state === "done" && <p role="status">すべてのチームを非公開にしました。</p>}
    {state === "failed" && <p role="alert">非公開に戻せませんでした。もう一度お試しください。</p>}
  </section>;
}

function Account({ email, onSignOut, load }: { email?: string; onSignOut: () => Promise<void>; load: LoadMyCondition }) {
  const [today, setToday] = useState<MyCondition | null | "failed">();
  const tick = useDayRefresh();
  useEffect(() => {
    let active = true;
    void load().then(result => { if (active) setToday(result); }, () => { if (active) setToday("failed"); });
    return () => { active = false; };
  }, [load, tick]);
  return <section className="other-tasks" id="account"><h2>アカウント</h2>
    <p>ログイン中 <strong>{email}</strong></p>
    <div><h3>今日のあなたの余裕</h3>
      {today === undefined ? <p role="status">読み込み中</p>
        : today === "failed" ? <p role="alert">今日の目安を読み込めませんでした。</p>
          : today === null ? <p>更新待ち</p>
            : <p><strong>{levelLabels[today.level]}</strong>・{today.score}点</p>}
      <small>点数はあなたの画面にだけ出ます。チームに見えるのは、あなたが選んだ範囲の段階だけです。体の状態を判定するものではありません。</small>
    </div>
    <div className="task-actions"><button onClick={() => void onSignOut()}>ログアウト</button></div>
  </section>;
}

interface Props {
  team?: Team; teams: readonly Team[]; userId: string; email?: string; hash: string; title: string; onSignOut: () => Promise<void>; api?: SettingsApi;
}
export function SettingsPage({ team, teams, userId, email, hash, title, onSignOut, api = settingsApi }: Props) {
  const [shares, setShares] = useState<TeamShare[] | null>();
  const [revision, setRevision] = useState(0);
  const [hiddenAll, setHiddenAll] = useState(0);
  const only = (section: string) => hash === "" || hash === section;
  const teamId = only("#share") ? team?.id : undefined;
  useEffect(() => {
    if (!teamId) return;
    let active = true;
    void api.listShares().then(rows => { if (active) setShares(rows); }, () => { if (active) setShares(null); });
    return () => { active = false; };
  }, [api, teamId, revision]);
  return <main className="content task-page">
    <header className="task-spread"><h1><Settings aria-hidden="true" />{title}</h1></header>
    {!hash && team && <SlackLinkSettings key={`${team.id}:${userId}:${team.status}`} team={team} userId={userId} />}
    {only("#share") && (team ? <>
      <ShareCard key={`${team.id}:${hiddenAll}`} team={team} api={api} onChanged={() => setRevision(value => value + 1)} />
      {team.status !== "stopped" && <NoticeCard key={`notice:${team.id}:${revision}`} groupId={team.id} />}
      <OtherTeams teams={teams} current={team.id} shares={shares} />
      <HideAll api={api} onDone={() => { setShares(undefined); setHiddenAll(value => value + 1); setRevision(value => value + 1); }} />
    </> : <section className="other-tasks"><h2>共有設定</h2><p>チームに入ると、チームごとに共有の範囲を選べます。</p></section>)}
    {only("#account") && <Account email={email} onSignOut={onSignOut} load={api.loadMyCondition} />}
    {only("#ai-consent") && <MuripoConsentSettings api={api.muripo} showTitle={!hash} />}
  </main>;
}
