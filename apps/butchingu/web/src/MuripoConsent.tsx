import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useDayRefresh } from "./dayRefresh";
import { muripoApi, type Consents, type MuripoApi, type Purpose } from "./muripo";
import { PageHeader } from "./PageHeader";

const providers = { judge: "Jev", generate: "Sarashina" };
const purposes = { judge: "判定", generate: "下書き" };

function Disclosure({ purpose }: { purpose: Purpose }) {
  return purpose === "judge" ? <>
    <p>TypeSafe の Jev に、今日と過去7日間の総合の段階、選んだ会議の開始時刻・長さ・人数を送ります。
      睡眠と予定の段階は、そのチームに共有中のものだけを送ります。</p>
    <small>会議の辞退と自動の下書きが妥当かを判定します。送った情報は保存される場合があります。</small>
  </> : <>
    <p>SB Intuitions の Sarashina に、文面の種類と調子だけを送ります。段階や会議の日時・人数は送りません。</p>
    <small>無償版では入出力が学習や開発に使われる場合があり、学習利用を止められません。</small>
  </>;
}

function ConsentScope() {
  return <small>氏名・メール・会議名・自由記述・点数・実測値は送りません。同意は全チーム共通で180日間有効です。
    メニューの「無理ぽAI」で取り消せます。送信済みの情報は取り戻せません。</small>;
}

export function ConsentPrompt({ purpose, onAccept, onTemplate, onCancel }: {
  purpose: Purpose; onAccept: () => void; onTemplate: () => void; onCancel: () => void;
}) {
  const [checked, setChecked] = useState(false);
  return <section className="share-consent" aria-labelledby="muripo-consent-heading">
    <h2 id="muripo-consent-heading">{providers[purpose]} による{purposes[purpose]}</h2>
    <Disclosure purpose={purpose} />
    <ConsentScope />
    {purpose === "generate" && <small>ひな形を選んだ場合も、Jev の判定をやり直します。</small>}
    <label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />
      {providers[purpose]} への送信に同意します</label>
    <div className="task-actions">
      <button disabled={!checked} onClick={onAccept}>{purpose === "judge" ? "同意して判定する" : "同意して作る"}</button>
      {purpose === "generate" && <button onClick={onTemplate}>AI を使わず、ひな形で作る</button>}
      <button onClick={onCancel}>やめる</button>
    </div>
  </section>;
}

export function MuripoConsentPage({ api = muripoApi }: { api?: Pick<MuripoApi, "consents" | "setConsent"> }) {
  const [state, setState] = useState<Consents | null>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>();
  const tick = useDayRefresh(!busy);
  useEffect(() => {
    let active = true;
    setState(undefined);
    void api.consents().then(row => { if (active) setState(row); }, () => { if (active) setState(null); });
    return () => { active = false; };
  }, [api, attempt, tick]);

  async function revoke(purpose: Purpose) {
    setBusy(true);
    setResult(undefined);
    try {
      const row = await api.setConsent(purpose, false);
      setState(row);
      setResult(row[purpose] ? "取り消せませんでした。" : `${providers[purpose]} への同意を取り消しました。`);
    } catch {
      setResult("取り消せませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }
  return <main className="content task-page">
    <PageHeader title="無理ぽAI" Icon={ShieldCheck} />
    <section className="other-tasks muripo-settings" aria-label="無理ぽAI の同意">
      {state === undefined ? <p role="status">同意の状態を読み込み中</p>
        : state === null ? <div role="alert">同意の状態を読み込めませんでした。
          <button onClick={() => { setState(undefined); setAttempt(n => n + 1); }}>再試行</button></div>
        : (["judge", "generate"] as const).map(purpose => <section key={purpose} aria-label={providers[purpose]}>
          <header className="task-spread">
            <h2>{providers[purpose]} による{purposes[purpose]}</h2>
            <strong>{state[purpose] ? "同意済み" : "未同意"}</strong>
          </header>
          <Disclosure purpose={purpose} />
          {state[purpose] && <div className="task-actions">
            <button disabled={busy} onClick={() => void revoke(purpose)}>{providers[purpose]} への同意を取り消す</button>
          </div>}
        </section>)}
      {result && <p role="status">{result}</p>}
      <ConsentScope />
      <small>同意は会議の「無理ぽ」で、文面を作るときに確認します。</small>
    </section>
  </main>;
}
