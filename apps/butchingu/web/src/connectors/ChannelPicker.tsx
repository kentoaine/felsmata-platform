import { useEffect, useState } from "react";
import { apiErrorCode } from "../api";
import type { OAuthProvider } from "../auth/connector-callback";
import { connectorProblem, connectors, type ChannelList } from "./connectors";

type Props = {
  groupId: string; name: OAuthProvider; busy: boolean;
  onSave: (id: string, revision: number) => void;
  onRevoked: () => void;
};

export function ChannelPicker({ groupId, name, busy, onSave, onRevoked }: Props) {
  const [list, setList] = useState<ChannelList>();
  const [error, setError] = useState("");
  const [id, setId] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setList(undefined);
    setError("");
    void connectors.channels(groupId, name).then(data => {
      if (!active) return;
      setList(data);
      setId(data.selected_id ?? "");
    }, async (failure: unknown) => {
      const code = await apiErrorCode(failure);
      if (!active) return;
      if (code === `${name}_reconnect_required`) onRevoked();
      else setError(connectorProblem(name, code));
    });
    return () => { active = false; };
  }, [groupId, name, attempt, onRevoked]);
  if (!list && !error) return <p role="status">チャンネルを読み込み中</p>;
  if (!list?.channels.length) return <>
    {error ? <p role="alert">{error}</p> : <p>{name === "slack"
      ? "チャンネルに Bot を追加してください。" : "Bot が閲覧・投稿できるテキストチャンネルを用意してください。"}</p>}
    <button disabled={busy} onClick={() => setAttempt(n => n + 1)}>チャンネルを再読み込み</button>
  </>;
  const options = list.channels;
  const selected = options.find(ch => ch.id === id);
  return <div className="connector-picker">
    <label>投稿先のチャンネル<select disabled={busy} value={selected?.id ?? ""} onChange={e => setId(e.target.value)}>
      <option value="">チャンネルを選択</option>
      {options.map(ch => <option key={ch.id} value={ch.id}>#{ch.name}
        {options.some(other => other.name === ch.name && other.id !== ch.id) ? `（${ch.id}）` : ""}</option>)}
    </select></label>
    <button disabled={busy || !selected || selected.id === list.selected_id}
      onClick={() => { if (selected) onSave(selected.id, list.revision); }}>投稿先を保存</button>
  </div>;
}
