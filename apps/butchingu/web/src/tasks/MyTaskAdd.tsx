import { useEffect, useState, type FormEvent } from "react";
import { createMyTask as defaultCreate, type CreateMyTask } from "./myTasks";
import {
  estimateWork as defaultEstimate, loadWorkKinds as defaultLoadKinds, minutesLabel,
  type EstimateWork, type LoadWorkKinds, type WorkEstimate, type WorkKind,
} from "./workKinds";

export interface MyTaskAddServices { create?: CreateMyTask; loadKinds?: LoadWorkKinds; estimate?: EstimateWork }
interface Props extends MyTaskAddServices { onCreated: () => void }

export function MyTaskAdd({ onCreated, create = defaultCreate, loadKinds = defaultLoadKinds, estimate = defaultEstimate }: Props) {
  const [kinds, setKinds] = useState<WorkKind[] | null>();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [kind, setKind] = useState("");
  const [quantity, setQuantity] = useState("");
  const [estimated, setEstimated] = useState<{ kind: string; amount: number; value: WorkEstimate | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void loadKinds().then(rows => { if (active) setKinds(rows); }, () => { if (active) setKinds(null); });
    return () => { active = false; };
  }, [loadKinds]);

  const chosen = kinds?.find(item => item.kind === kind);
  const amount = Number(quantity);
  const inRange = Boolean(chosen) && Number.isInteger(amount) && amount >= 1 && chosen !== undefined && amount <= chosen.maxQuantity;
  const result = estimated && chosen && estimated.kind === chosen.kind && estimated.amount === amount ? estimated.value : undefined;
  const trimmed = title.trim();
  const valid = trimmed !== "" && [...trimmed].length <= 120 && (!kind || inRange);

  useEffect(() => {
    if (!chosen || !inRange) return;
    let active = true;
    const key = { kind: chosen.kind, amount };
    void estimate(key.kind, amount).then(value => { if (active) setEstimated({ ...key, value }); }, () => { if (active) setEstimated({ ...key, value: null }); });
    return () => { active = false; };
  }, [chosen, inRange, amount, estimate]);

  function pick(value: string) {
    setKind(value);
    setQuantity(String(kinds?.find(item => item.kind === value)?.defaultQuantity ?? ""));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      await create({ title: trimmed, dueDate: due, ...(kind ? { kind, quantity: amount } : {}) });
      setTitle(""); setDue(""); setKind(""); setQuantity(""); setEstimated(undefined);
      onCreated();
    } catch {
      setError("追加できませんでした。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return <form className="task-fields my-task-add" aria-label="個人タスクを追加" onSubmit={event => void submit(event)}>
    <label>タイトル<input value={title} maxLength={120} onChange={event => setTitle(event.target.value)} /></label>
    <label>期限<input type="date" value={due} onChange={event => setDue(event.target.value)} /></label>
    <label>類型
      <select value={kind} disabled={!kinds} onChange={event => pick(event.target.value)}>
        <option value="">決めない</option>
        {kinds?.map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}
      </select>
    </label>
    {kinds === null && <small role="status">類型を読み込めませんでした。類型を決めずに追加できます。</small>}
    {chosen && <label>量（{chosen.unit}）
      <input type="number" inputMode="numeric" min={1} max={chosen.maxQuantity} step={1} value={quantity}
        aria-invalid={!inRange} onChange={event => setQuantity(event.target.value)} />
    </label>}
    {chosen && !inRange && <small role="alert">1 から {chosen.maxQuantity} までの整数で入れてください。</small>}
    {chosen && inRange && <div role="status" aria-label="見込み">
      {result === undefined ? <small>見込みを計算中</small>
        : result === null ? <small>見込みを計算できませんでした。追加はできます。</small>
          : <><strong>見込み 約{minutesLabel(result.totalMinutes)}</strong>
            {result.capped && <small>上限に合わせた時間です。</small>}
            <ul>{result.phases.filter(phase => !phase.skipped).map(phase =>
              <li key={phase.key}>{phase.name} {minutesLabel(phase.minutes)}</li>)}</ul></>}
    </div>}
    {error && <small role="alert">{error}</small>}
    <div className="task-actions"><button className="primary" type="submit" disabled={!valid || busy}>追加</button></div>
  </form>;
}
