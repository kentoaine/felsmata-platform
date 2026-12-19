import { useEffect, useState, type FormEvent } from "react";
import { Settings2 } from "lucide-react";
import { PageHeader } from "./PageHeader";
import { typeColor, type TaskType } from "./tasks";
import {
  failedWith, fallbackTypeId, teamSettingsRepository, typeColors, type TeamSettings, type TeamSettingsRepository,
} from "./teamSettings";
import type { Team } from "./teams";
import "./tasks.css";

const nameLength = (value: string) => Array.from(value.trim()).length;
const validName = (value: string) => nameLength(value) >= 1 && nameLength(value) <= 40;

function NameForm({ label, initial, busy, submit, cancel }: {
  label: string; initial: string; busy: boolean; submit: (name: string) => void; cancel?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const changed = value.trim() !== initial.trim();
  function send(event: FormEvent) {
    event.preventDefault();
    if (validName(value) && changed) submit(value.trim());
  }
  return <form className="team-name-form" onSubmit={send}>
    <label>{label}<input value={value} maxLength={80} aria-invalid={nameLength(value) > 40}
      onChange={event => setValue(event.target.value)} /></label>
    {nameLength(value) > 40 && <small role="alert">40字以内で入力してください。</small>}
    <div className="task-actions">
      {cancel && <button type="button" disabled={busy} onClick={cancel}>やめる</button>}
      <button disabled={busy || !changed || !validName(value)}>{initial ? "保存" : "追加"}</button>
    </div>
  </form>;
}

function TypeRow({ type, editable, busy, onRename, onRemove }: {
  type: TaskType; editable: boolean; busy: boolean; onRename: (name: string) => Promise<boolean>; onRemove: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "remove">("view");
  const fixed = type.id === fallbackTypeId;
  const dot = <i aria-hidden="true" style={{ backgroundColor: typeColor(type) }} />;
  if (mode === "rename") return <li>{dot}<NameForm label={`「${type.name}」の新しい名前`} initial={type.name} busy={busy}
    cancel={() => setMode("view")} submit={name => void onRename(name).then(done => { if (done) setMode("view"); })} /></li>;
  return <li>
    {dot}<strong>{type.name}</strong>
    {fixed ? <small>担当の種類が消えたタスクの行き先です</small> : editable && mode === "view" && <div className="task-actions">
      <button disabled={busy} onClick={() => setMode("rename")}>名前を変える</button>
      <button className="caution" disabled={busy} onClick={() => setMode("remove")}>削除</button>
    </div>}
    {mode === "remove" && <div className="task-delete" role="group" aria-label={`「${type.name}」の削除の確認`}>
      <p>「{type.name}」を削除します。この種類のタスクは「その他」になります。元に戻せません。</p>
      <div className="task-actions">
        <button disabled={busy} onClick={() => setMode("view")}>やめる</button>
        <button className="caution" disabled={busy} onClick={() => void onRemove().then(done => { if (!done) setMode("view"); })}>削除する</button>
      </div>
    </div>}
  </li>;
}

interface Props {
  team: Team; userId: string; repository?: TeamSettingsRepository;
  onRenamed: (name: string) => void; onLeft: () => void;
}
export function TeamSettingsPage({ team, userId, repository = teamSettingsRepository, onRenamed, onLeft }: Props) {
  const [settings, setSettings] = useState<TeamSettings | null>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean }>();
  const [leaving, setLeaving] = useState(false);
  const [adding, setAdding] = useState(0);
  useEffect(() => {
    let active = true;
    void repository.load(team.id, userId).then(result => { if (active) setSettings(result); }, () => { if (active) setSettings(null); });
    return () => { active = false; };
  }, [repository, team.id, userId, revision]);

  async function run(action: () => Promise<void>, done: string, failure: (error: unknown) => string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ text: done, failed: false });
      return true;
    } catch (error) {
      setMessage({ text: failure(error), failed: true });
      return false;
    } finally {
      setBusy(false);
    }
  }
  const generic = () => "保存できませんでした。もう一度お試しください。";
  const typeFailure = (error: unknown) => failedWith(error, 409) ? "同じ名前の種類があります。" : generic();
  async function changeTypes(action: () => Promise<void>, done: string) {
    const ok = await run(action, done, typeFailure);
    if (ok) setRevision(value => value + 1);
    return ok;
  }

  const header = <PageHeader title="チーム設定" Icon={Settings2} />;
  if (settings === undefined) return <main className="content task-page">{header}<p role="status">チーム設定を読み込み中</p></main>;
  if (settings === null) return <main className="content task-page">{header}
    <div role="alert">チーム設定を読み込めませんでした。<button onClick={() => { setSettings(undefined); setRevision(n => n + 1); }}>再試行</button></div>
  </main>;
  const editable = settings.owner && team.status !== "stopped";
  const nextColor = typeColors[settings.types.length % typeColors.length] ?? typeColors[0];
  return <main className="content task-page team-settings">{header}
    {message && <p role={message.failed ? "alert" : "status"}>{message.text}</p>}
    <section className="other-tasks" aria-labelledby="team-name">
      <h2 id="team-name">名前</h2>
      {editable ? <NameForm key={team.name} label="チームの名前" initial={team.name} busy={busy}
        submit={name => void run(() => repository.rename(team.id, name), "名前を変えました。", generic).then(ok => { if (ok) onRenamed(name); })} />
        : <><p className="team-name">{team.name}</p><small>{team.status === "stopped" ? "停止中のチームは変えられません。" : "名前は作成者が変えられます。"}</small></>}
    </section>
    <section className="other-tasks" aria-labelledby="team-types">
      <h2 id="team-types">作業の種類</h2>
      <ul className="type-list">{settings.types.map(type => <TypeRow key={`${type.id}:${type.name}`} type={type} editable={editable} busy={busy}
        onRename={name => changeTypes(() => repository.renameType(team.id, type.id, name), "種類の名前を変えました。")}
        onRemove={() => changeTypes(() => repository.removeType(team.id, type.id), "種類を削除しました。")} />)}</ul>
      {editable ? <NameForm key={adding} label="新しい種類" initial="" busy={busy} submit={name => void changeTypes(
        () => repository.addType(team.id, name, nextColor), "種類を追加しました。").then(ok => { if (ok) setAdding(n => n + 1); })} />
        : <small>種類は作成者が管理します。</small>}
    </section>
    <section className="other-tasks" aria-labelledby="team-leave">
      <h2 id="team-leave">退出</h2>
      {leaving ? <div className="task-delete" role="group" aria-label="退出の確認">
        <p>「{team.name}」から退出します。チームのタスクの担当から外れます。戻るには、もう一度招待が必要です。</p>
        <div className="task-actions">
          <button disabled={busy} onClick={() => setLeaving(false)}>やめる</button>
          <button className="caution" disabled={busy} onClick={() => void run(() => repository.leave(team.id), "退出しました。",
            error => failedWith(error, 403) && settings.owner
              ? "ほかに作成者がいないため、退出できません。" : "退出できませんでした。もう一度お試しください。")
            .then(ok => { if (ok) onLeft(); else setLeaving(false); })}>退出する</button>
        </div>
      </div> : <div className="task-actions">
        <button className="caution" disabled={busy} onClick={() => { setLeaving(true); setMessage(undefined); }}>このチームから退出</button>
      </div>}
    </section>
  </main>;
}
