import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { ApiError } from "./api";
import { createTeam } from "./teams";
import "./tasks.css";
import { PageHeader } from "./PageHeader";

function creationErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.response.status === 429) return "短時間に作りすぎました。1分ほど待ってからお試しください。";
    if (error.response.status === 403) return "このアカウントではチームを作成できません。";
  }
  return "作成できませんでした。もう一度お試しください。";
}

export function CreateTeamPage({ onCreated }: { onCreated: (team: { id: string }) => void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [submittedName, setSubmittedName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trimmed = submittedName ?? name.trim();
  const tooLong = [...trimmed].length > 40;
  const valid = trimmed !== "" && !tooLong;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    setSubmittedName(trimmed);
    setBusy(true);
    setError("");
    try {
      onCreated(await createTeam(id, trimmed));
    } catch (error) {
      setError(creationErrorMessage(error));
      setBusy(false);
    }
  }

  return <main className="content task-page">
    <PageHeader title="チームを作成" Icon={Plus} />
    <form className="task-fields team-create" onSubmit={event => void submit(event)}>
      <label>グループ名<input required value={submittedName ?? name} disabled={submittedName !== undefined} aria-invalid={tooLong}
        onChange={event => setName(event.target.value)} /></label>
      {tooLong && <small role="alert">グループ名は40字以内で入力してください。</small>}
      {error && <p role="alert">{error}</p>}
      <div className="task-actions"><button className="primary" disabled={busy || !valid}>{error ? "もう一度送る" : "作成"}</button></div>
    </form>
  </main>;
}
