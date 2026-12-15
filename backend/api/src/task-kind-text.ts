import { TASK_KIND_TABLE, estimateTask, taskKindSpec, type TaskKindSpec } from "@felsmata/rhythm";
import { ALL_PHASES, type CurrentWeight } from "./call-weight";
import { isTaskKind, phaseWeight } from "./task-plan";

const PER_MANY = 1000;
const round = (value: number, digits = 1) => String(Number(value.toFixed(digits)));

/** 暗算でずれないよう、固定の分と1単位あたりの分を式のまま渡す。 */
function baseline(spec: TaskKindSpec): string {
  const fixed = spec.phases.reduce((sum, phase) => sum + phase.fixedMinutes, 0);
  const perUnit = spec.phases.reduce((sum, phase) => sum + phase.minutesPerUnit, 0);
  const total = estimateTask(spec, null, []).totalMinutes;
  const rate = perUnit < 1 ? `${String(PER_MANY)}${spec.unit}あたり${round(perUnit * PER_MANY)}分` : `1${spec.unit}あたり${round(perUnit)}分`;
  return `固定${round(fixed)}分+${rate}(${String(spec.defaultQuantity)}${spec.unit}なら、工程ごとに5分単位に丸めて合計${String(total)}分)`;
}

/** 通話のエージェントに渡す、類型ごとの基準と聞く質問。1行1類型。 */
export function taskKindsForCall(): string {
  return TASK_KIND_TABLE.map((spec) => `${spec.label}(単位: ${spec.unit}): ${baseline(spec)}。聞くこと: ${spec.hearingQuestions.join(" / ")}`).join("\n");
}

/** 通話の抽出で、モデルが kind と工程の key を選ぶための一覧。 */
export function taskKindsForExtraction(): string {
  return TASK_KIND_TABLE.map((spec) =>
    `${spec.kind}=${spec.label}(単位: ${spec.unit}) 工程: ${spec.phases.map((phase) => `${phase.key}=${phase.name}${phase.skippable ? "" : "(省略不可)"}`).join("、")}`,
  ).join("\n");
}

function effect(weight: CurrentWeight): string {
  if (weight.skip) return "省略";
  return weight.multiplier === 1 ? "基準どおり" : `×${round(weight.multiplier, 2)}`;
}

/** 通話には見積もりの補正も示す。進め方の変更を抽出する対象は本人が決めた工程と全体だけ。 */
export function taskWeightsText(weights: readonly CurrentWeight[], keys: boolean): string {
  const lines = weights.flatMap((weight) => {
    if (!isTaskKind(weight.kind)) return [];
    const spec = taskKindSpec(weight.kind);
    if (weight.phase_key === "@actuals") {
      if (keys || weight.source !== "actuals" || weight.multiplier === 1) return [];
      const phases = weights.filter((row) => row.kind === weight.kind).map(phaseWeight);
      const estimate = estimateTask(spec, null, phases);
      return [`${spec.label}: 所要時間に${effect(weight)}（進め方も反映した合計は${String(estimate.quantity)}${spec.unit}で${String(estimate.totalMinutes)}分）`];
    }
    const phase = spec.phases.find((item) => item.key === weight.phase_key);
    if (weight.phase_key !== ALL_PHASES && !phase) return [];
    const target = keys ? `${weight.kind}/${weight.phase_key}` : `${spec.label}: ${phase?.name ?? "全体"}`;
    return [`${target}=${effect(weight)}`];
  });
  return lines.join(" / ");
}
