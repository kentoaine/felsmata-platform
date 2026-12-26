import { TASK_KIND_TABLE, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import type { CurrentWeight } from "../calls/call-weight";
import { inRangeQuantity, isTaskKind } from "./task-plan";
import { taskScope } from "./task-scope";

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
  if (kind === "social_post") return ["投稿", "件"];
  const { unit } = taskKindSpec(kind);
  return unit === "字" ? ["字", "文字"] : [unit];
}

const withoutDigitCommas = (text: string) => text.replace(/(\d),(?=\d{3})/gu, "$1");

function counts(text: string) {
  const clean = withoutDigitCommas(text.normalize("NFKC"));
  const pattern = /(?<!第\s*|[\d.一二三四五六七八九十百千万])(\d+|[一二三四五六七八九十百千万]+)\s*(つ|個|行動|ステップ|枚|文字|字|本|回分|問|ページ|投稿|件|人|名)(?!目)/gu;
  return Array.from(clean.matchAll(pattern), match => ({
    value: match[1], unit: match[2] ?? "",
    end: match.index + match[0].length,
    before: clean.slice(0, match.index).trimEnd(), after: clean.slice(match.index + match[0].length).trimStart(),
  }));
}

function isQuantity(kind: TaskKind, { unit, before, after }: ReturnType<typeof counts>[number]) {
  if (!countUnits(kind).includes(unit)) return false;
  if (unit !== "件" || (kind !== "social_post" && kind !== "coursework")) return true;
  const left = before.replace(/(?:を|が|は)?(?:合計|計|全部で)?$/u, "");
  const right = after.replace(/^の/u, "");
  if (!left && !right) return true;
  return kind === "social_post"
    ? /(?:投稿(?:文)?|ポスト|告知|下書き|SNS)$/iu.test(left) || /^(?:投稿|ポスト|告知|下書き)/u.test(right)
    : /(?:課題|ワークシート|回答|宿題)$/u.test(left) || /^(?:課題|ワークシート|回答|宿題)/u.test(right);
}

function targets(kind: TaskKind, values: ReturnType<typeof counts>) {
  const units = countUnits(kind);
  const totals = new Set<number>();
  const parts = new Set<number>();
  for (const [index, current] of values.entries()) {
    const next = values[index + 1];
    if (!next || !units.includes(current.unit) || !units.includes(next.unit)
      || (!isQuantity(kind, current) && !isQuantity(kind, next))) continue;
    const between = next.before.slice(current.end).replace(/\s+/gu, "");
    if (/^(?:の?うち|の?内|中の?)[、,]?$/u.test(between)) {
      totals.add(index);
      parts.add(index + 1);
    } else if (/^(?:\(|\[)全$/u.test(between)) {
      totals.add(index + 1);
      parts.add(index);
    }
  }
  const eligible = values.filter((c, i) => !totals.has(i) && (parts.has(i) || isQuantity(kind, c)));
  return { eligible, subset: parts.size > 0 };
}

function uniqueAmount(kind: TaskKind, values: ReturnType<typeof counts>) {
  const amounts = new Set(values.map(c => Number(c.value)));
  if (amounts.size !== 1) return null;
  const [amount] = amounts;
  return inRangeQuantity(taskKindSpec(kind), amount ?? null);
}

export function writtenQuantity(kind: TaskKind, text: string): number | null {
  if (!hasCountUnit(kind)) return null;
  return uniqueAmount(kind, targets(kind, counts(text)).eligible);
}

/** 所要時間と同時に話した個数・量は、本人の言葉に数と単位がそろうものだけ採る。 */
export function spokenCounts(speech: string) {
  const values = counts(speech);
  const matches = (number: number, value: string | undefined) => value === String(number) || value === kanjiNumber(number);
  return ({ actionCount, kind, quantity }: { actionCount: number | null; kind: TaskKind | null; quantity: number | null }) => {
    const word = actionCount && spokenOnes[actionCount - 1];
    return {
      actionCount: actionCount && ((word && speech.includes(word))
        || values.some(c => ["つ", "個", "行動", "ステップ"].includes(c.unit) && matches(actionCount, c.value)))
        ? actionCount : null,
      quantity: quantity && kind && targets(kind, values).eligible.some(c => matches(quantity, c.value)) ? quantity : null,
    };
  };
}

type ExtractedTask = {
  title: string; goal: string | null; kind: TaskKind | null; quantity: number | null; actionCount: number | null;
};

function discussionLength(item: ExtractedTask, problems: number | null, speech: string) {
  const { goal, quantity } = item;
  if (!problems || !goal || !goal.includes("考察") || /字/u.test(goal)
    || item.kind !== "report" || !inRangeQuantity(taskKindSpec("report"), quantity)) return goal;
  const lines = withoutDigitCommas(speech).split(/[。\n！？]/u).filter(line => /考察/u.test(line));
  const [line] = lines;
  if (lines.length !== 1 || !line || /違う|やっぱり|ではなく|じゃな|取り消/u.test(line)
    || writtenQuantity("problemset", line) !== problems || !/考察(?:は|を|が)?\d+文?字/u.test(line)) return goal;
  const lengths = [...line.matchAll(/(\d+)文?字/gu)];
  if (lengths.length !== 1 || Number(lengths[0]?.[1]) !== quantity) return goal;
  const result = goal.replace("考察", "考察（" + String(quantity) + "字）");
  return result.length <= 200 ? result : goal;
}

export function taskFromSpeech(item: ExtractedTask, speech: string, checkEstimates: boolean, verify: ReturnType<typeof spokenCounts>) {
  const scope = taskScope({ title: item.title, goal: item.goal ?? "" }, null, []);
  const kind = scope.kind ?? (scope.question ? null : item.kind);
  const changed = kind !== item.kind;
  const evidence = kind && hasCountUnit(kind) ? targets(kind, counts(scope.text)) : null;
  const checkAmount = changed || !!evidence && (evidence.subset || evidence.eligible.length > 1);
  const amount = kind && evidence && checkAmount ? uniqueAmount(kind, evidence.eligible)
    : changed ? null : item.quantity;
  const spoken = verify({ kind, quantity: amount, actionCount: item.actionCount });
  const quantity = checkEstimates || checkAmount || kind === "coursework" || kind === "social_post"
    ? spoken.quantity : amount;
  const goal = kind === "problemset" && changed ? discussionLength(item, quantity, speech) : item.goal;
  return { kind, quantity, goal, actionCount: checkEstimates ? spoken.actionCount : item.actionCount };
}

function label(kind: TaskKind) {
  const spec = taskKindSpec(kind);
  return hasCountUnit(kind) ? `${spec.label}(単位: ${spec.unit})` : spec.label;
}

export function taskKindsForCall(): string {
  return TASK_KIND_TABLE.map(spec => label(spec.kind)).join("\n");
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
