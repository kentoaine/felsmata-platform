import { useCallback, useEffect, useRef, useState } from "react";
import { Plug } from "lucide-react";
import { apiErrorCode } from "./api";
import { ChannelPicker } from "./ChannelPicker";
import { channelLabel, connectionStates, connectorProblem, connectors, labels, providers, type Connection, type Pairing } from "./connectors";
import { LinePairing } from "./LinePairing";
import { PageHeader } from "./PageHeader";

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
    <span className="connector-state" data-status={current.status} role="status">{connectionStates[current.status]}</span>
    {current.connected && <div className="connector-target">
      {name !== "line" && <p>{name === "slack" ? "ワークスペース" : "サーバー"} <strong>{current.workspace_name}</strong></p>}
      <p>現在の投稿先 {channelLabel(name, current.channel_name)}</p>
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
    {owner && <div className="connector-actions">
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
      setData(result);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [groupId, attempt]);

  const rows = providers.flatMap(name => data?.connectors.find(row => row.provider === name) ?? []);
  const ready = rows.filter(row => row.status !== "not_configured");
  const waiting = rows.filter(row => row.status === "not_configured");
  return <main className="content task-page"><PageHeader title="コネクタ" Icon={Plug} />
    {failed && <div className="connector-actions">
      <p role="alert">接続を読み込めませんでした。</p>
      <button onClick={() => setAttempt(n => n + 1)}>再試行</button>
    </div>}
    {!failed && !data && <p role="status">接続を読み込み中</p>}
    {data && stopped && <p>停止中のチームです。</p>}
    {data && !stopped && !data.owner && ready.length > 0 && <p>接続の管理は owner が行います。</p>}
    {waiting.length > 0 && <section className="connector-pending" aria-labelledby="connector-pending">
      <h2 id="connector-pending">{ready.length ? `${waiting.map(row => labels[row.provider]).join("・")} は準備中` : "連携は準備中"}</h2>
      <p>サーバーの準備が済んでいないため、いまは{ready.length ? "" : "連携を"}追加できません。準備が済むと、ここに追加の操作が出ます。</p>
      <ul aria-label="準備中の連携先">{waiting.map(row => <li key={row.provider}>{labels[row.provider]}</li>)}</ul>
    </section>}
    {ready.length > 0 && <div className="connector-list">
      {ready.map(initial => <section key={initial.provider} className="connector-card" aria-label={labels[initial.provider]}>
        <h2>{labels[initial.provider]}</h2>
        <ConnectorCard groupId={groupId} initial={initial} stopped={stopped} owner={data?.owner ?? false} />
      </section>)}
    </div>}
  </main>;
}
