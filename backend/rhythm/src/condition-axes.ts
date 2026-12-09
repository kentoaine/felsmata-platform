/**
 * 今日の余裕の目安を作る3つの軸と、その段階。段階の判定は iPhone の推定器（ConditionEstimator.swift）だけが行い、
 * サーバーには段階の列挙だけが届く。睡眠時間や心拍などの値はここに来ない。
 *
 * - high: 余裕がある側（睡眠は長め、回復の傾向はふだんより高め、予定はゆとりあり）
 * - mid: 真ん中（睡眠は基準付近、回復の傾向はふだん並み、予定のゆとりは少なめ）
 * - low: 余裕が少ない側（睡眠は短め、回復の傾向はふだんより低め、予定のゆとりはほぼなし）
 *
 * 記録が足りない・今日の記録がまだない軸は null にして、判断に使わない。
 */
export type AxisBand = "high" | "mid" | "low";
export type AxisKind = "sleep" | "recovery" | "schedule";

export interface ConditionAxes {
  sleep?: AxisBand | null;
  recovery?: AxisBand | null;
  schedule?: AxisBand | null;
}

export const AXIS_ORDER: readonly AxisKind[] = ["sleep", "recovery", "schedule"];

/**
 * 今日の目安をどの軸が下げて（上げて）いるか。1行の説明の元になる。
 * - 段階が low の軸があれば、それを「下げている」として並べる。
 * - なければ high の軸を「上げている」として並べる。
 * - どちらもなければ、全体の段階だけで言う（level）。
 * 並びは睡眠・回復・予定の順で固定する。iPhone の表示と通話のメモで同じ規則を使う（fixtures/condition-drivers.json）。
 */
export interface ConditionDrivers {
  direction: "down" | "up" | "level";
  axes: AxisKind[];
}

export function conditionDrivers(axes: ConditionAxes): ConditionDrivers {
  const down = AXIS_ORDER.filter(kind => axes[kind] === "low");
  if (down.length > 0) return { direction: "down", axes: down };
  const up = AXIS_ORDER.filter(kind => axes[kind] === "high");
  if (up.length > 0) return { direction: "up", axes: up };
  return { direction: "level", axes: [] };
}
