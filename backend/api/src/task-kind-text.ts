import { TASK_KIND_TABLE, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import type { CurrentWeight } from "./call-weight";
import { inRangeQuantity, isTaskKind } from "./task-plan";

/** 発表や会議の長さを作業量に読み替えない。枚数・字数などの量は任意。 */
export function hasCountUnit(kind: TaskKind): boolean {
  return taskKindSpec(kind).unit !== "分";
}

const spokenOnes = ["ひとつ", "ふたつ", "みっつ", "よっつ", "いつつ", "むっつ", "ななつ", "やっつ", "ここのつ"];

function kanjiNumber(number: number): string {
  if (number < 10) return "一二三四五六七八九"[number - 1] ?? "";
  for (const [place, unit] of [[10000, "万"], [1000, "千"], [100, "百"], [10, "十"]] as const) {
    if (number < place) continue;
    const head = Math.floor(number / place);
    return (head === 1 && place < 10000 ? "" : kanjiNumber(head)) + unit + kanjiNumber(number % place);
  }
  return "";
}

function countUnits(kind: TaskKind): string[] {
  if (kind === "coordination") return ["人", "名"];
  if (kind === "exam") return ["回分"];
  const { unit } = taskKindSpec(kind);
  return unit === "字" ? ["字", "文字"] : [unit];
}

const withoutDigitCommas = (text: string) => text.replace(/(\d),(?=\d{3})/gu, "$1");

/** 題名や基準に「8000字」のように書かれた、種類の範囲に収まる量のうち最大のもの。「第3問」「2枚目」は量ではない。 */
export function writtenQuantity(kind: TaskKind, text: string): number | null {
  if (!hasCountUnit(kind)) return null;
  const units = countUnits(kind).join("|");
  const amounts = [...withoutDigitCommas(text.normalize("NFKC")).matchAll(new RegExp(`(?<!第\\s*|[\\d.])(\\d+)\\s*(?:${units})(?!目)`, "gu"))]
    .flatMap(([, value]) => inRangeQuantity(taskKindSpec(kind), Number(value)) ?? []);
  return amounts.length ? Math.max(...amounts) : null;
}

/** 所要時間と同時に話した個数・量は、本人の言葉に数と単位がそろうものだけ採る。 */
export function spokenCounts(speech: string) {
  const text = withoutDigitCommas(speech);
  const counts = [...text.matchAll(/([0-9]+|[一二三四五六七八九十百千万]+)(つ|個|行動|ステップ|枚|文字|字|本|回分|問|ページ|件|人|名)/gu)];
  const mentions = (number: number, units: string[]) => counts.some(([, value, unit]) =>
    unit && units.includes(unit) && (value === String(number) || value === kanjiNumber(number)));
  return ({ actionCount, kind, quantity }: { actionCount: number | null; kind: TaskKind | null; quantity: number | null }) => {
    const word = actionCount && spokenOnes[actionCount - 1];
    return {
      actionCount: actionCount && ((word && text.includes(word)) || mentions(actionCount, ["つ", "個", "行動", "ステップ"]))
        ? actionCount : null,
      quantity: quantity && mentions(quantity, kind ? countUnits(kind) : []) ? quantity : null,
    };
  };
}

function label(kind: TaskKind) {
  const spec = taskKindSpec(kind);
  return hasCountUnit(kind) ? `${spec.label}(単位: ${spec.unit})` : spec.label;
}

export function taskKindsForCall(): string {
  return TASK_KIND_TABLE.map(spec => {
    const questions = spec.hearingQuestions.filter(q => !q.includes("何分"));
    return `${label(spec.kind)}。聞くこと: ${questions.join(" / ")}`;
  }).join("\n");
}

/** 通話の抽出で、モデルが kind と省略できる工程の key を選ぶための一覧。 */
export function taskKindsForExtraction(): string {
  return TASK_KIND_TABLE.map(spec =>
    `${spec.kind}=${label(spec.kind)} 工程: ${spec.phases.map(phase => `${phase.key}=${phase.name}${phase.skippable ? "" : "(省略不可)"}`).join("、")}`,
  ).join("\n");
}

export function taskWeightsText(weights: readonly CurrentWeight[], keys: boolean): string {
  return weights.flatMap(weight => {
    if (weight.source === "actuals" || !weight.skip || !isTaskKind(weight.kind)) return [];
    const spec = taskKindSpec(weight.kind);
    const phase = spec.phases.find(p => p.key === weight.phase_key && p.skippable);
    if (!phase) return [];
    const target = keys ? `${weight.kind}/${phase.key}` : `${spec.label}: ${phase.name}`;
    return [`${target}=省略`];
  }).join(" / ");
}
