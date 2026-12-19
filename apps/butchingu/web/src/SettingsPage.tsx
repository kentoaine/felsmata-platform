import { useEffect, useState, type FormEvent } from "react";
import { Eye, Lock, Settings } from "lucide-react";
import { levelLabels } from "./conditions";
import { useDayRefresh } from "./dayRefresh";
import { loadMyCondition as defaultLoadMyCondition, type LoadMyCondition, type MyCondition } from "./myCondition";
import { displayNameLimit, setDisplayName } from "./members";
import { PageHeader } from "./PageHeader";
import { currentPolicyVersion, policyTexts } from "./sharePolicy";
import {
  getShare as defaultGetShare, hideAllShares as defaultHideAllShares, listShares as defaultListShares,
  saveShare as defaultSaveShare, shareFailure, type Share, type ShareScope, type TeamShare,
} from "./shares";
import { listGroupMembers } from "./tasks";
import type { Team } from "./teams";
import "./tasks.css";

const confirmedDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" });
const scopeLabels: Record<ShareScope, string> = { hidden: "非公開", overall: "総合の段階だけ", axes: "軸の段階も" };
const scopeNotes = {
  hidden: "あなたのコンディションは誰にも見えません。",
  overall: "「余裕あり」「いつもどおり」「余裕は少なめ」のどれかと、更新時刻。",
};

export interface ShareApi {
  getShare: typeof defaultGetShare;
  saveShare: typeof defaultSaveShare;
  listShares: typeof defaultListShares;
  hideAllShares: typeof defaultHideAllShares;
}
export const shareApi: ShareApi = {
  getShare: defaultGetShare, saveShare: defaultSaveShare, listShares: defaultListShares, hideAllShares: defaultHideAllShares,
};

type Failure = "failed" | "not_ready" | "scope_not_allowed";
const failureText: Record<Failure, string> = {
  failed: "保存できませんでした。もう一度お試しください。",
  not_ready: "共有の同意文がまだ承認されていないため、いまは共有を始められません。あなたの段階は、このチームに見えないままです。",
  scope_not_allowed: "この範囲は、いまの同意文では選べません。",
};

function ShareCard({ team, api, onChanged }: { team: Team; api: ShareApi; onChanged: () => void }) {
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
      if (reason === "consent_version_not_approved") {
        setChoice(share?.scope === "hidden" ? "hidden" : "overall");
        setAgreed(false);
      }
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

function HideAll({ api, onDone }: { api: ShareApi; onDone: () => void }) {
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
        <button disabled={busy} onClick={() => void hide()}>非公開にする</button>
      </div>
    </> : <div className="task-actions"><button onClick={() => { setConfirming(true); setState(undefined); }}><Lock aria-hidden="true" />すべて非公開にする</button></div>}
    {state === "done" && <p role="status">すべてのチームを非公開にしました。</p>}
    {state === "failed" && <p role="alert">非公開に戻せませんでした。もう一度お試しください。</p>}
  </section>;
}

export function SettingsPage({ email, onSignOut, load = defaultLoadMyCondition }: {
  email?: string; onSignOut: () => Promise<void>; load?: LoadMyCondition;
}) {
  const [today, setToday] = useState<MyCondition | null | "failed">();
  const tick = useDayRefresh();
  useEffect(() => {
    let active = true;
    void load().then(result => { if (active) setToday(result); }, () => { if (active) setToday("failed"); });
    return () => { active = false; };
  }, [load, tick]);
  return <main className="content task-page">
    <PageHeader title="設定" Icon={Settings} />
    <section className="other-tasks" aria-labelledby="account"><h2 id="account">アカウント</h2>
      <p>ログイン中 <strong>{email}</strong></p>
      <div><h3>今日のあなたの余裕</h3>
        {today === undefined ? <p role="status">読み込み中</p>
          : today === "failed" ? <p role="alert">今日の目安を読み込めませんでした。</p>
            : today === null ? <p>更新待ち</p>
              : <p><strong>{levelLabels[today.level]}</strong>・{today.score}点</p>}
        <small>点数はあなたの画面にだけ出ます。チームに見えるのは、あなたが選んだ範囲の段階だけです。体の状態を判定するものではありません。</small>
      </div>
      <div className="task-actions"><button onClick={() => void onSignOut()}>ログアウト</button></div>
    </section>
  </main>;
}

export interface NameApi {
  load(groupId: string, userId: string): Promise<string | null>;
  save(groupId: string, name: string | null): Promise<unknown>;
}
export const nameApi: NameApi = {
  async load(groupId, userId) {
    const { members } = await listGroupMembers(groupId);
    return members.find(member => member.user_id === userId)?.display_name ?? null;
  },
  save: setDisplayName,
};

function DisplayNameCard({ team, userId, api }: { team: Team; userId: string; api: NameApi }) {
  const [saved, setSaved] = useState<{ name: string | null } | null>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"done" | "failed">();
  const stopped = team.status === "stopped";
  useEffect(() => {
    if (stopped) return;
    let active = true;
    void api.load(team.id, userId).then(name => {
      if (!active) return;
      setSaved({ name });
      setDraft(name ?? "");
    }, () => { if (active) setSaved(null); });
    return () => { active = false; };
  }, [api, team.id, userId, stopped]);
  const trimmed = draft.trim();
  const tooLong = [...trimmed].length > displayNameLimit;
  const changed = Boolean(saved) && (trimmed || null) !== saved?.name;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || tooLong || !changed) return;
    setBusy(true);
    setState(undefined);
    try {
      await api.save(team.id, trimmed || null);
      setSaved({ name: trimmed || null });
      setDraft(trimmed);
      setState("done");
    } catch {
      setState("failed");
    } finally {
      setBusy(false);
    }
  }
  if (stopped) return null;
  return <section className="other-tasks" aria-labelledby="display-name"><h2 id="display-name">このチームでの名前</h2>
    {saved === undefined ? <p role="status">読み込み中</p> : saved === null ? <p role="alert">名前を読み込めませんでした。</p>
      : <form className="task-fields display-name" onSubmit={event => void save(event)}>
        <label>名前（{displayNameLimit}字まで）<input value={draft} aria-invalid={tooLong} placeholder="未設定"
          onChange={event => { setDraft(event.target.value); setState(undefined); }} /></label>
        <small>チームのメンバーに見えます。入力した名前だけを使い、メールアドレスやアカウントの氏名は出しません。空にすると番号で表示します。</small>
        {tooLong && <small role="alert">{displayNameLimit}字以内で入力してください。</small>}
        {state === "done" && <p role="status">保存しました</p>}
        {state === "failed" && <p role="alert">保存できませんでした。もう一度お試しください。</p>}
        <div className="task-actions"><button type="submit" disabled={busy || tooLong || !changed}>名前を保存</button></div>
      </form>}
  </section>;
}

export function SharePage({ team, teams, userId, api = shareApi, names = nameApi }: {
  team: Team; teams: readonly Team[]; userId: string; api?: ShareApi; names?: NameApi;
}) {
  const [shares, setShares] = useState<TeamShare[] | null>();
  const [revision, setRevision] = useState(0);
  const [hiddenAll, setHiddenAll] = useState(0);
  useEffect(() => {
    let active = true;
    void api.listShares().then(rows => { if (active) setShares(rows); }, () => { if (active) setShares(null); });
    return () => { active = false; };
  }, [api, revision]);
  return <main className="content task-page">
    <PageHeader title="共有範囲" Icon={Eye} />
    <DisplayNameCard key={team.id} team={team} userId={userId} api={names} />
    <ShareCard key={`${team.id}:${hiddenAll}`} team={team} api={api} onChanged={() => setRevision(value => value + 1)} />
    <OtherTeams teams={teams} current={team.id} shares={shares} />
    <HideAll api={api} onDone={() => { setShares(undefined); setHiddenAll(value => value + 1); setRevision(value => value + 1); }} />
  </main>;
}
