import { useCallback, useEffect, useRef, useState } from "react";
import { Plug } from "lucide-react";
import { apiErrorCode } from "./api";
import { ChannelPicker } from "./ChannelPicker";
import { connectorProblem, connectors, labels, providers, type Connection, type Pairing } from "./connectors";
import { LinePairing } from "./LinePairing";

const states = {
  disconnected: "未接続", active: "接続済み", reconnect_required: "再接続が必要", not_configured: "サーバー未設定",
};
type Props = { groupId: string; stopped: boolean };

function ConnectorCard({ groupId, stopped, owner, initial }: Props & { owner: boolean; initial: Connection }) {
  const [current, setCurrent] = useState(initial);
  const [pairing, setPairing] = useState<Pairing>();
  const [editing, setEditing] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const name = current.provider;
  const label = labels[name];
  const manage = owner && !stopped;
  const reconnect = current.status === "reconnect_required";
  const update = useCallback((next: Connection) => {
    setCurrent(next);
    setEditing(false);
    setPairing(undefined);
    setError("");
  }, []);
  const revoked = useCallback(() => {
    setCurrent(row => row.connected ? { ...row, status: "reconnect_required" } : row);
    setEditing(false);
  }, []);
  const expired = useCallback(() => {
    setPairing(undefined);
    setError("合言葉の期限が切れました。もう一度発行してください。");
  }, []);

  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (failure) {
      const code = await apiErrorCode(failure);
      if (!mounted.current) return;
      if (code === `${name}_reconnect_required`) return revoked();
      if (code === "conflict" || code === `invalid_${name}_channel`) {
        const latest = await connectors.read(groupId, name).catch(() => null);
        if (!mounted.current) return;
        if (latest) update(latest);
        setReload(n => n + 1);
      }
      setError(connectorProblem(name, code));
    } finally { if (mounted.current) setBusy(false); }
  }

  const install = () => void act(async () => {
    const result = await connectors.install(groupId, name);
    if (!mounted.current) return;
    if (typeof result === "string") window.location.assign(result);
    else setPairing(result);
  });
  const disconnect = () => void act(async () => {
    if (!current.connected) return;
    const warning = await connectors.disconnect(groupId, name, current.revision);
    update({ provider: name, connected: false, status: "disconnected" });
    setError(warning);
  });

  return <>
    <span className="connector-state" data-status={current.status} role="status">{states[current.status]}</span>
    {current.status === "not_configured" && <p>{connectorProblem(name, name + "_not_configured")}</p>}
    {current.connected && <div className="connector-target">
      {name !== "line" && <p>{name === "slack" ? "ワークスペース" : "サーバー"} <strong>{current.workspace_name}</strong></p>}
      <p>現在の投稿先 {current.channel_name ? (name === "line" ? current.channel_name : "#" + current.channel_name) : "未設定"}</p>
    </div>}
    {reconnect && <p>{connectorProblem(name, name + "_reconnect_required")}</p>}
    {error && <p role="alert">{error}</p>}
    {manage && pairing && <LinePairing groupId={groupId} pairing={pairing} revision={current.connected ? current.revision : undefined}
      onConnected={update} onExpired={expired} />}
    {manage && name !== "line" && current.status === "active" && (!current.channel_name || editing) &&
      <ChannelPicker key={reload} groupId={groupId} name={name} busy={busy} onRevoked={revoked}
        onSave={(id, revision) => void act(async () => {
          await connectors.setChannel(groupId, name, id, revision);
          update(await connectors.read(groupId, name));
        })} />}
    {owner && current.status !== "not_configured" && <div className="connector-actions">
      {manage && !pairing && (reconnect || !current.connected) && <button disabled={busy} onClick={install}>
        {reconnect ? `${label} に再接続` : name === "line" ? "LINE をつなぐ" : `${label} に追加`}
      </button>}
      {manage && !pairing && current.status === "active" && current.channel_name && <button disabled={busy}
        onClick={name === "line" ? install : () => setEditing(!editing)}>{editing ? "変更をやめる" : "投稿先を変更"}</button>}
      {current.connected && <button disabled={busy} onClick={disconnect}>接続を解除</button>}
    </div>}
  </>;
}

export function ConnectorsPage({ groupId, stopped }: Props) {
  const [data, setData] = useState<Awaited<ReturnType<typeof connectors.list>>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    void connectors.list(groupId).then(result => {
      if (!active) return;
      if (providers.every(name => result.connectors.some(row => row.provider === name))) setData(result);
      else setFailed(true);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [groupId, attempt]);

  return <main className="content"><h1><Plug aria-hidden="true" />コネクタ</h1>
    {failed && <div className="connector-actions">
      <p role="alert">接続を読み込めませんでした。</p>
      <button onClick={() => setAttempt(n => n + 1)}>再試行</button>
    </div>}
    {!failed && !data && <p role="status">接続を読み込み中</p>}
    {data && stopped && <p>停止中のチームです。</p>}
    {data && !stopped && !data.owner && <p>接続の管理は owner が行います。</p>}
    <div className="connector-list">
      {providers.map(name => {
        const initial = data?.connectors.find(row => row.provider === name);
        return <section key={name} className="connector-card" aria-label={labels[name]}>
          <h2>{labels[name]}</h2>
          {data && initial && <ConnectorCard groupId={groupId} initial={initial} stopped={stopped} owner={data.owner} />}
        </section>;
      })}
    </div>
  </main>;
}
