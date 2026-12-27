import { useEffect, useState } from "react";
import { apiErrorCode } from "../api";
import { connectorProblem, connectors, type Connection, type Pairing } from "./connectors";

type Props = {
  groupId: string; pairing: Pairing; revision?: number;
  onConnected: (current: Connection) => void;
  onExpired: () => void;
};

export function LinePairing({ groupId, pairing, revision, onConnected, onExpired }: Props) {
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("コピー");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    const final = new AbortController();
    const expires = Date.parse(pairing.expires_at);
    let timer: number;
    const timeout = window.setTimeout(() => {
      request.abort();
      window.clearTimeout(timer);
      setChecking(true);
      void poll(final.signal);
    }, Math.max(0, expires - Date.now()));
    async function poll(signal: AbortSignal) {
      try {
        const current = await connectors.read(groupId, "line", signal);
        if (signal.aborted) return;
        if (current.status === "active" && current.revision !== revision) {
          onConnected(current);
          return;
        }
        setError("");
      } catch (failure) {
        const code = await apiErrorCode(failure);
        if (signal.aborted) return;
        setError(connectorProblem("line", code));
      }
      if (signal === final.signal) onExpired();
      else if (Date.now() < expires) timer = window.setTimeout(() => void poll(signal), 3000);
    }
    timer = window.setTimeout(() => void poll(request.signal), 3000);
    return () => {
      request.abort();
      final.abort();
      window.clearTimeout(timeout);
      window.clearTimeout(timer);
    };
  }, [groupId, pairing, revision, onConnected, onExpired]);

  async function copyPhrase() {
    try {
      await navigator.clipboard.writeText(pairing.phrase);
      setCopy("コピーしました");
    } catch { setCopy("合言葉を選択してコピーしてください"); }
  }

  if (checking) return <p role="status">接続を確認しています。</p>;
  return <div className="line-pairing">
    <ol>
      <li><a href={pairing.friend_url} target="_blank" rel="noreferrer">Bot を友だちに追加</a></li>
      <li>投稿先のグループに Bot を招待</li>
      <li>そのグループで合言葉だけを送信</li>
    </ol>
    <div><code>{pairing.phrase}</code><button onClick={() => void copyPhrase()}>{copy}</button></div>
    <p role="status">接続を待っています。合言葉は
      <time dateTime={pairing.expires_at}>{new Date(pairing.expires_at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}</time>
      まで有効です。</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}
