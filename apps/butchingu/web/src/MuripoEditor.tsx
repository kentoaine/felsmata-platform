import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Copy, PenLine, RefreshCw } from "lucide-react";
import { ApiRequestError } from "./api";
import type { Meeting } from "./meetings";
import { ConsentPrompt } from "./MuripoConsent";
import { muripoApi, type DraftResult, type Kind, type Purpose, type Tone } from "./muripo";

export interface MuripoDestinationProps {
  meeting: Meeting; text: string; disabled: boolean; actions: (send?: ReactNode) => ReactNode;
}
interface Props { meeting: Meeting; disabled: boolean; Destination?: ComponentType<MuripoDestinationProps> }
type Draft = Extract<DraftResult, { draft: string }>;
interface Writing { text: string; original?: Draft; suggestion?: Draft }

const kinds = [["decline", "辞退"], ["reschedule", "日程の変更"], ["async", "非同期での参加"]] as const;
const tones = [["polite", "丁寧"], ["brief", "簡潔"]] as const;

function source(draft: Draft) {
  return <span className={`muripo-source ${draft.source}`}>{draft.source === "template" ? "ひな形" : "AI の下書き"}</span>;
}

function DraftNote({ draft }: { draft: Draft }) {
  if (draft.source !== "template") return null;
  return <small>{draft.reason === "generation_failed" && "下書きを作れなかったため、ひな形に切り替えました。"}
    {(draft.reason === "disabled" || draft.reason === "not_configured") && "現在はひな形を使えます。"}
    文面に AI は使っていません。</small>;
}

function errorText(error: unknown) {
  if (error instanceof ApiRequestError) {
    if (error.status === 429) return "少し待ってから、もう一度お試しください。";
    if (error.status === 409) return "終了した会議です。";
    if (error.status === 403 || error.status === 404) return "この会議の下書きは作れません。";
  }
  return "文面を作れませんでした。もう一度お試しください。";
}

export function MuripoEditor({ meeting, disabled, Destination }: Props) {
  const [kind, setKind] = useState<Kind>("decline");
  const [tone, setTone] = useState<Tone>("polite");
  const [writing, setWriting] = useState<Writing>({ text: "" });
  const { text, original, suggestion } = writing;
  const [outcome, setOutcome] = useState<{ result: DraftResult; templateOnly: boolean }>();
  const result = outcome?.result;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [copy, setCopy] = useState<"done" | "failed">();
  const controller = useRef<AbortController | null>(null);
  const edits = useRef(0);
  const status = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const purpose = result?.reason === "needs_judge_consent" ? "judge"
    : result?.reason === "needs_generate_consent" ? "generate" : undefined;

  useEffect(() => {
    if (disabled) {
      setOutcome(undefined);
      setBusy(false);
    }
    return () => controller.current?.abort();
  }, [disabled]);
  useEffect(() => {
    if (!result || !status.current || document.activeElement === field.current) return;
    status.current.focus({ preventScroll: true });
    const top = status.current.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight / 2) {
      status.current.scrollIntoView({ block: "start" });
    }
  }, [result]);
  useEffect(() => setCopy(undefined), [text]);

  async function create(consent?: Purpose, templateOnly = false) {
    if (busy || disabled) return;
    const startedAtEdit = edits.current;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setFailure(undefined);
    setOutcome(undefined);
    setWriting(({ text, original }) => ({ text, original }));
    let saving = !!consent;
    try {
      if (consent) {
        const saved = await muripoApi.setConsent(consent, true);
        if (request.signal.aborted) return;
        if (!saved[consent]) {
          setFailure("同意を保存できませんでした。");
          return;
        }
        saving = false;
      }
      const reply = await muripoApi.draft(meeting.groupId, meeting.id, kind, tone, templateOnly, request.signal);
      if (request.signal.aborted) return;
      setOutcome({ result: reply, templateOnly });
      if (reply.reason === "needs_judge_consent" || reply.reason === "needs_generate_consent") return;
      const editedWhileWaiting = edits.current !== startedAtEdit;
      setWriting(current => {
        if (editedWhileWaiting || (current.text && current.text !== current.original?.draft)) {
          return { ...current, suggestion: reply.source === "none" ? undefined : reply };
        }
        return reply.source === "none" ? { text: "" } : { text: reply.draft, original: reply };
      });
    } catch (error) {
      if (!request.signal.aborted) setFailure(saving ? "同意を保存できませんでした。" : errorText(error));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      if (field.current?.value === text) setCopy("done");
    } catch {
      if (field.current?.value !== text) return;
      field.current.select();
      setCopy("failed");
    }
  }

  if (disabled && !text) return null;
  const retry = result || original || failure;
  const actions = (send?: ReactNode) => <div className="task-actions">
    {copy === "done" && <small role="status">コピーしました</small>}
    {copy === "failed" && <small role="alert">コピーできませんでした。選択した文面を手動でコピーできます。</small>}
    <button className={send ? undefined : "primary"} disabled={!text.trim()} onClick={() => void copyText()}><Copy aria-hidden="true" />コピー</button>
    {send}
  </div>;
  return <section className="other-tasks muripo-editor" aria-label="会議の文面">
    {!disabled && <>
      <div className="muripo-controls">
        <fieldset disabled={busy || !!purpose} className="task-choices">
          <legend>種類</legend>
          {kinds.map(([value, label]) => <label key={value}>
            <input name="kind" type="radio" checked={kind === value} onChange={() => setKind(value)} />{label}
          </label>)}
        </fieldset>
        <fieldset disabled={busy || !!purpose} className="task-choices">
          <legend>文の調子</legend>
          {tones.map(([value, label]) => <label key={value}>
            <input name="tone" type="radio" checked={tone === value} onChange={() => setTone(value)} />{label}
          </label>)}
        </fieldset>
        {!purpose && <div className="task-actions">
          <button className="muripo-create" disabled={busy} onClick={() => void create()}>{retry ? <RefreshCw aria-hidden="true" /> : <PenLine aria-hidden="true" />}
            {busy ? "確認中" : retry ? "作り直す" : "文面を作る"}</button>
        </div>}
      </div>
      {failure && <p role="alert">{failure}</p>}
      {result && <div className="muripo-result" role="status" tabIndex={-1} ref={status}>
        <strong>{result.decision === "allowed" ? "生成できます" : "今は生成しません"}</strong>
        {result.reason === "judge_unavailable" && <small>{result.cause === "no_today_record"
          ? "今日の余裕が記録されていないため、判定できません。iPhone の FELSMATA で記録すると判定できます。"
          : "判定できませんでした。"}</small>}
        {result.reason === "changed" && <small>同意や会議の情報が変わりました。もう一度お試しください。</small>}
        {(result.reason === "judge_unavailable" || result.reason === "denied") && <>
          <small>下の欄に自分で書いて、コピーできます。</small>
          <div className="task-actions">
            <button onClick={() => field.current?.focus()}><PenLine aria-hidden="true" />自分で書く</button>
          </div>
        </>}
      </div>}
      {purpose && <ConsentPrompt key={purpose} purpose={purpose} onAccept={() => void create(purpose, outcome?.templateOnly)}
        onTemplate={() => void create(undefined, true)} onCancel={() => setOutcome(undefined)} />}
      {suggestion && <div className="share-consent">
        <div className="task-spread"><h3>新しい文面</h3>{source(suggestion)}</div>
        <DraftNote draft={suggestion} />
        <p>{suggestion.draft}</p>
        <div className="task-actions">
          <button onClick={() => setWriting({ text, original })}>入力した文面を残す</button>
          <button onClick={() => setWriting({ text: suggestion.draft, original: suggestion })}>新しい文面に置き換える</button>
        </div>
      </div>}
    </>}
    <div className="muripo-writing">
      <div className="task-spread">
        <label htmlFor="muripo-text">文面</label>
        {original && source(original)}
      </div>
      {original && <DraftNote draft={original} />}
      <textarea id="muripo-text" ref={field} value={text} rows={5} placeholder="ここに自分で書くこともできます"
        onChange={event => {
          edits.current++;
          setWriting({ ...writing, text: event.target.value, original: event.target.value ? original : undefined });
        }} />
      <small>自動送信やカレンダーの出欠変更はしません。</small>
    </div>
    {Destination ? <Destination meeting={meeting} text={text} disabled={disabled} actions={actions} /> : actions()}
  </section>;
}
