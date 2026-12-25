// 文献が示すのは関連の向き。作業量への換算と幅は製品上の初期値。
export const model = {
  usual: 60, floor: 0.45, ceiling: 1, sensitivity: { min: 0.5, max: 1.5 },
  short: { points: 20, goodCredit: 1, cognitive: 0.12, physical: 0.04, basis: 1, carry: [0, 0.5, 0.25] },
  debt: { points: 5, cognitive: 0.03, physical: 0.01, max: 8, basis: 3, carry: [0, 0.75, 0.5, 0.25], keep: 0.5 },
  irregular: { points: 10, cognitive: 0.03, max: 3, basis: 1 },
  timeShare: 0.5, nights: 7,
  recovery: {
    points: 15, minimumDays: 14, fullDays: 28, margin: 0.5, max: 2, hrvOnly: 0.75,
    time: 0.03, cognitive: 0.04, physical: 0.1,
  },
  subjective: {
    tired: { time: 0.8, cognitive: 0.8, physical: 0.85 },
    exhausted: { time: 0.6, cognitive: 0.6, physical: 0.65 },
  },
  ease: 0.8,
  summary: { low: 0.8, uncertain: 0.15 },
  uncertainty: {
    base: 0.06, sleep: 0.07, recovery: 0.05, subjective: 0.07, nights: 0.04, days: 0.03,
    penalty: 0.2, perDay: 0.05, min: 0.05, max: 0.35, observedMargin: 0.001,
  },
  day: { focus: 300, heavy: 180, availablePercent: 65, estimateFactor: 1.25, tightShare: 0.85, windDownBuffer: 30, heavyBreak: 10 },
  rhythm: { firstHour: 0.7, short: 0.6, afternoon: 0.75, evening: 0.9, late: 0.7, lateDebt: 0.6, windDown: 0.5 },
  legacy: { usual: 1, short: 0.8, very_short: 0.63, unknown: 0.75, recovery: 0.1 },
} as const;
