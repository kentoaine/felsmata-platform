import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { createTeam } from "./teams";
import "./tasks.css";

export function CreateTeamPage({ onCreated }: { onCreated: (team: { id: string }) => void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trimmed = name.trim();
  const tooLong = [...trimmed].length > 40;
  const valid = trimmed !== "" && !tooLong;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      onCreated(await createTeam(id, trimmed));
    } catch {
      setError("作成できませんでした。もう一度お試しください。");
      setBusy(false);
    }
  }

  return <main className="content task-page">
    <h1><Plus aria-hidden="true" />チームを作成</h1>
    <form className="task-fields team-create" onSubmit={event => void submit(event)}>
      <label>グループ名<input required value={name} disabled={busy} aria-invalid={tooLong}
        onChange={event => setName(event.target.value)} /></label>
      {tooLong && <small role="alert">グループ名は40字以内で入力してください。</small>}
      {error && <p role="alert">{error}</p>}
      <div className="task-actions"><button className="primary" disabled={busy || !valid}>作成</button></div>
    </form>
  </main>;
}
