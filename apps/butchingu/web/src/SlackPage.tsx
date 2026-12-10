import { useEffect, useRef, useState } from "react";
import { Plug } from "lucide-react";
import { Link, Navigate } from "react-router-dom";
import { slack, type Channel, type Connection } from "./slack";
import { slackCallback } from "./slack-callback";
import { listGroupMembers } from "./tasks";

export function SlackCallbackPage() {
  const [groupId, setGroupId] = useState("");
  const [failed, setFailed] = useState(false);
  const completion = useRef<ReturnType<typeof slack.complete> | null>(null);
  useEffect(() => {
    if (!slackCallback?.code || !slackCallback.state) return;
    let active = true;
    completion.current ??= slack.complete(slackCallback.code, slackCallback.state);
    void completion.current.then(({ group_id }) => { if (active) setGroupId(group_id); },
      () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (groupId) return <Navigate replace to={`/t/${groupId}/connectors`} />;
  return <main className="content"><h1>Slack の接続</h1>
    {failed || !slackCallback?.code || !slackCallback.state
      ? <><p role="alert">接続を完了できませんでした。チームのコネクタからもう一度お試しください。</p><Link to="/">チームに戻る</Link></>
      : <p role="status">接続を確認しています。</p>}
  </main>;
}

function ChannelPicker({ groupId, saved, busy, save }: {
  groupId: string; saved: string | null; busy: boolean; save: (channel: Channel) => void;
}) {
  const [channels, setChannels] = useState<Channel[] | null>();
  const [id, setId] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setChannels(undefined);
    void slack.channels(groupId).then(rows => { if (active) setChannels(rows); },
      () => { if (active) setChannels(null); });
    return () => { active = false; };
  }, [groupId, attempt]);
  if (channels === undefined) return <p role="status">チャンネルを読み込み中</p>;
  if (channels === null || !channels.length) return <>
    {channels === null ? <p role="alert">チャンネルを読み込めませんでした。</p> : <p>チャンネルに Bot を追加してください。</p>}
    <button disabled={busy} onClick={() => setAttempt(n => n + 1)}>チャンネルを再読み込み</button>
  </>;
  const savedId = channels.find(ch => ch.name === saved)?.id ?? "";
  const selected = channels.find(ch => ch.id === (id || savedId));
  return <>
    <label>投稿先のチャンネル<select disabled={busy} value={selected?.id ?? ""} onChange={e => setId(e.target.value)}>
      <option value="">チャンネルを選択</option>
      {channels.map(ch => <option key={ch.id} value={ch.id}>#{ch.name}</option>)}
    </select></label>
    <button className="primary" disabled={busy || !selected || selected.id === savedId}
      onClick={() => { if (selected) save(selected); }}>投稿先を保存</button>
  </>;
}

export function SlackPage({ groupId, userId, stopped }: { groupId: string; userId: string; stopped: boolean }) {
  const [data, setData] = useState<{ connection: Connection; owner: boolean }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setError("");
    void Promise.all([slack.connection(groupId), listGroupMembers(groupId)]).then(([connection, { members }]) => {
      const owner = members.some(m => m.user_id === userId && m.role === "owner" && m.status === "active");
      if (active) setData({ connection, owner });
    }, () => { if (active) setError("Slack の接続を読み込めませんでした。"); });
    return () => { active = false; };
  }, [groupId, userId, attempt]);

  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await operation(); }
    catch { if (mounted.current) setError("操作を完了できませんでした。接続の状態を確認してください。"); }
    finally { if (mounted.current) setBusy(false); }
  }

  const connection = data?.connection;
  const connected = connection && "workspace_name" in connection ? connection : null;
  const manage = data?.owner && !stopped;
  const reconnect = connected?.status === "reconnect_required";
  const install = <button className="primary" disabled={busy} onClick={() => void act(async () => {
    const url = await slack.install(groupId);
    if (mounted.current) window.location.assign(url);
  })}>{reconnect ? "Slack に再接続" : "Slack に追加"}</button>;
  return <main className="content"><h1><Plug aria-hidden="true" />コネクタ</h1>
    <section className="slack-card" aria-label="Slack"><h2>Slack</h2>
      {error && <p role="alert">{error}</p>}
      {!data && (error ? <button onClick={() => setAttempt(n => n + 1)}>再試行</button> : <p role="status">接続を読み込み中</p>)}
      {data && (connected ? <>
        <p>ワークスペース <strong>{connected.workspace_name}</strong></p>
        <p>現在の投稿先 {connected.channel_name ? `#${connected.channel_name}` : "未設定"}</p>
        {reconnect && <p role="status">Slack との接続が切れています。再接続してください。</p>}
        {manage && (reconnect ? install
          : <ChannelPicker groupId={groupId} saved={connected.channel_name} busy={busy} save={channel => void act(async () => {
            await slack.setChannel(groupId, channel);
            setData({ ...data, connection: { ...connected, channel_name: channel.name } });
          })} />)}
        {data.owner && <button disabled={busy} onClick={() => void act(async () => {
          await slack.disconnect(groupId);
          setData({ ...data, connection: { connected: false } });
        })}>接続を解除</button>}
      </> : manage ? install : <p>{stopped ? "停止中のチームです。" : "owner が接続できます。"}</p>)}
    </section>
  </main>;
}
