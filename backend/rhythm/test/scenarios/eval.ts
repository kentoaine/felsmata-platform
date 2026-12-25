import { deepStrictEqual, ok } from "node:assert/strict";
import { legacyCapacity, projectSchedule } from "../../src/index.js";
import { baseline, loadBaseline, loadP1, p1 } from "./baseline.js";
import { currentWeek, original, replay, scenarios } from "./friday.js";

function row(name: string, result: ReturnType<typeof replay> | ReturnType<typeof currentWeek>) {
  const { metrics } = result;
  const rate = "offered" in result && result.offered
    ? `${(100 * result.resolved / result.offered).toFixed(1)}% (${String(result.resolved)}/${String(result.offered)})` : "—";
  return {
    条件: name, 締切: metrics.onTime ? "達成" : "未達", 未完: metrics.unfinished, 余白超過: metrics.buffer,
    低余力日の重作業: metrics.heavyOnLowDays,
    日最大: metrics.peak, 締切前24時間: (100 * metrics.share).toFixed(1) + "%",
    変更量: metrics.changes, うち未配置増減: metrics.unplacedChanges, "月〜金": metrics.daily.join("/"),
    工程の余裕: "slack" in result ? result.slack.map(d => d === null ? "未配置" : String(d)).join("/") : "—",
    不足解消率: rate,
  };
}

const before = replay(loadBaseline(), undefined, original);
const compatible = replay((input, rest) => projectSchedule({
  ...input, days: input.days.map((day, i) => ({ ...day, capacity: legacyCapacity({ rest: i === 0 ? rest : "unknown" }) })),
}), undefined, original);
deepStrictEqual(compatible, before);

const previous = loadP1();
const rows = [row("main 旧条件", before)];
for (const scenario of [original, ...scenarios]) {
  const old = replay(previous, undefined, scenario);
  const current = currentWeek(scenario);
  if (scenario === original || scenario === scenarios[0]) ok(current.metrics.onTime && current.metrics.share < before.metrics.share);
  rows.push(row("P1 " + scenario.name, old), row("P2 " + scenario.name, current));
}
process.stdout.write(`金曜17時締切。水曜の余力低下と木曜朝の予定追加。比較元 main ${baseline}、P1 ${p1}\n`);
console.table(rows);
process.stdout.write("旧条件は木曜に負債を解消。4工程以降は水曜の負債を金曜まで持ち越す。火曜中断は60分で止め、残りを翌朝に回す。ほかは予定分を完了。\n");
process.stdout.write("締切前24時間の割合は総必要分数が分母。未完の分数と併読する。低余力日は点数なしでも同じ条件で判定し、頭か体の負荷3の作業を数える。\n");
process.stdout.write("作業量は分。変更量は日を移した分を一度だけ数え、未配置への出入りを内数で示す。main は翌日以降の余力の仮定も異なる。\n");
process.stdout.write("余裕は月曜時点の工程順（日）。不足解消率は各朝に不足が消えた案の数÷全提案数。提案なし・未対応は —。提案は実行に反映しない。\n");
