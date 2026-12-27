import { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiRequestError } from "../api";
import { channelLabel, connectionStates, connectorProblem, connectors, labels, providers,
  type Connection, type MeetingMessage, type MessageTarget, type Provider, type SendResult } from "../connectors/connectors";
import type { MuripoDestinationProps } from "./MuripoEditor";

type List = { rows: Connection[]; limits: Record<Provider, number>; selected?: Provider };
type Attempt = MeetingMessage & { revision: number; result: SendResult };
const attendanceNotice = {
  decline: "送信すると出欠は「欠席」になります。",
  reschedule: "送信すると元の時間は「欠席」になります。",
  async: "送信すると出欠は「非同期」になります。",
};

function available(row: Connection): row is MessageTarget {
  return row.status === "active" && !!row.channel_name?.trim();
}

function guidance({ provider, status }: Connection) {
  if (status === "active") return "投稿先が未設定です。owner が投稿先を選べます。";
  if (status === "reconnect_required") return connectorProblem(provider, provider + "_reconnect_required");
  const setup = status === "not_configured" ? connectorProblem(provider, provider + "_not_configured") : "";
  return `このチームでは ${labels[provider]} が未接続です。${setup}接続は owner が行います。`;
}

function useWaitSeconds(until = 0) {
  const [, tick] = useState(0);
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const waiting = seconds > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => tick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [waiting]);
  return seconds;
}

export function MuripoDestination({ meeting, userId, kind, text, disabled, actions, onSent }: MuripoDestinationProps) {
  const { groupId } = meeting;
  const [listing, setList] = useState<List | "forbidden" | "failed">();
  const list = typeof listing === "object" ? listing : undefined;
  const [reload, setReload] = useState(0);
  const [attempts, setAttempts] = useState<Partial<Record<Provider, Attempt>>>({});
  const [confirmed, setConfirmed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const selected = list?.rows.find(row => row.provider === list.selected);
  const target = selected && available(selected) ? selected : undefined;
  const previous = selected && attempts[selected.provider];
  const sameTarget = previous && target && previous.revision === target.revision;
  const result = sameTarget || previous?.result.status === "changed" ? previous?.result : undefined;
  const same = sameTarget && previous.text === text && previous.kind === kind;
  const repeat = same && result?.status === "sent";
  const seconds = useWaitSeconds(previous?.result.status === "waiting" ? previous.result.until : 0);
  const limit = target && list ? list.limits[target.provider] : 0;
  const length = target?.provider === "slack" ? Array.from(text).length : text.length;
  const blocked = disabled || busy || !text.trim() || length > limit || seconds > 0
    || (same && result?.status === "unknown" && result.final) || (repeat && confirmed !== previous.sendId);

  useEffect(() => {
    let active = true;
    void connectors.list(groupId, "message_limits").then(({ connectors: rows, message_limits: limits }) => {
      if (!active) return;
      const ready = rows.filter(available);
      setList(limits ? { rows, limits, selected: ready.length === 1 ? ready[0]?.provider : undefined } : "failed");
    }, error => {
      if (active) setList(error instanceof ApiRequestError && [401, 403].includes(error.status) ? "forbidden" : "failed");
    });
    return () => { active = false; };
  }, [groupId, reload]);

  async function send() {
    if (!target || blocked || sending.current || Date.parse(meeting.endAt) <= Date.now()) return;
    const { provider, revision } = target;
    const reuseId = result?.status === "retry" || ((result?.status === "waiting" || result?.status === "unknown") && !result.final);
    const sendId = same && reuseId ? previous.sendId : crypto.randomUUID();
    sending.current = true;
    setBusy(true);
    setConfirmed(undefined);
    try {
      const message = { sendId, meetingId: meeting.id, kind, text };
      const reply = await connectors.send(groupId, target, message, userId);
      if (reply.status === "changed") {
        setList(data => typeof data === "object" ? { ...data, rows: data.rows.map(row => row.provider === provider ? reply.current : row) } : data);
      }
      setAttempts(sent => ({ ...sent, [provider]: { ...message, revision, result: reply } }));
      if (reply.status === "sent") onSent();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const channel = target && channelLabel(target.provider, target.channel_name);
  const feedback = target && (busy ? <p role="status">{channel} に送信中</p>
    : seconds > 0 ? <p role="timer">あと {seconds} 秒お待ちください。</p>
    : result?.status === "sent" ? <div className="muripo-controls">
      <p role="status">{repeat && <strong>連絡済み</strong>}
        <span>{!same && "前の文面を "}{labels[target.provider]} の {channel} に送りました。</span></p>
      {!disabled && repeat && <label><input type="checkbox" checked={confirmed === previous.sendId}
        onChange={event => setConfirmed(event.target.checked ? previous.sendId : undefined)} />同じ文面をもう一度送る</label>}
    </div>
    : result?.status === "unknown" ? <p role="alert">{connectorProblem(target.provider, target.provider + "_delivery_unknown")}
      {result.final && "必要に応じて文面をコピーできます。"}</p>
    : same && (result?.status === "failed" || result?.status === "retry") && <p role="alert">{result.message}</p>);
  if (disabled) return <>{feedback}{actions()}</>;
  const retry = <button onClick={() => { setList(undefined); setReload(value => value + 1); }}>接続を再確認</button>;
  if (!list) return <>
    {listing ? <div role="alert">{listing === "forbidden" ? "ログイン状態とチームの参加権限を確認してください。" : "送り先を読み込めませんでした。"}
      文面はコピーできます。{retry}</div> : <small role="status">送り先を読み込み中</small>}
    {actions()}
  </>;

  return <>
    <div className="muripo-controls">
      <fieldset className="task-choices muripo-targets" disabled={busy}>
        <legend>送り先</legend>
        {providers.map(name => {
          const row = list.rows.find(item => item.provider === name);
          return row && <label key={name}>
            <input type="radio" name="destination" checked={name === list.selected}
              onChange={() => { setList({ ...list, selected: name }); setConfirmed(undefined); }} />
            <span>{labels[name]}{row.connected && row.channel_name && " " + channelLabel(name, row.channel_name)}</span>{" "}
            <small>{connectionStates[row.status]}</small>
          </label>;
        })}
      </fieldset>
    </div>
    {result?.status === "changed" && (selected?.status === "active" || selected?.status === "disconnected") &&
      <p role="alert">送り先が変わりました。{target && `${labels[target.provider]} の ${channel} を確認してください。`}</p>}
    {!target && (selected || !list.rows.some(available)) && <div className="task-choices" role="status">
      <small>{selected ? guidance(selected) : "このチームに使える送り先がありません。"}文面をコピーして、ご自身で送信してください。</small>
      <Link to={`/t/${encodeURIComponent(groupId)}/connectors`} target="_blank" rel="noreferrer">コネクタを開く</Link>{retry}
    </div>}
    {target && (length > limit ? <p role="alert">{labels[target.provider]} の本文は {limit} 文字までです。{length - limit} 文字減らしてください。</p>
      : <small>{attendanceNotice[kind]}表示名と会議名・日時も送ります。</small>)}
    {feedback}
    {actions(target && <button className="primary" disabled={blocked} onClick={() => void send()}>
      <Send aria-hidden="true" />{channel} に送る</button>)}
  </>;
}
