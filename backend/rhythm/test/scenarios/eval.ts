import { deepStrictEqual, ok } from "node:assert/strict";
import { legacyCapacity, projectSchedule } from "../../src/index.js";
import { baseline, loadBaseline, loadP1, p1 } from "./baseline.js";
import { currentWeek, replay, scenarios } from "./friday.js";

function row(name: string, result: ReturnType<typeof replay> | ReturnType<typeof currentWeek>) {
  const { metrics } = result;
  const rate = "offered" in result && result.offered
    ? `${(100 * result.resolved / result.offered).toFixed(1)}% (${String(result.resolved)}/${String(result.offered)})` : "—";
  return {
    条件: name, 締切: metrics.onTime ? "達成" : "未達", 余白超過: metrics.buffer,
    日最大: metrics.peak, 締切前24時間: (100 * metrics.share).toFixed(1) + "%",
    変更量: metrics.changes, "月〜金": metrics.daily.join("/"),
    工程の余裕: "slack" in result ? result.slack.map(d => d === null ? "未配置" : String(d)).join("/") : "—",
    不足解消率: rate,
  };
}

const before = replay(loadBaseline());
const compatible = replay((input, rest) => projectSchedule({
  ...input, days: input.days.map((day, i) => ({ ...day, capacity: legacyCapacity({ rest: i === 0 ? rest : "unknown" }) })),
}));
deepStrictEqual(compatible, before);

const previous = loadP1();
const rows = [row("main 4工程", before)];
for (const scenario of scenarios) {
  const old = replay(previous, undefined, scenario);
  const current = currentWeek(scenario);
  if (scenario === scenarios[0]) ok(current.metrics.share < before.metrics.share);
  rows.push(row("P1 " + scenario.name, old), row("P2 " + scenario.name, current));
}
process.stdout.write(`金曜17時締切。水曜の余力低下と木曜朝の予定追加。比較元 main ${baseline}、P1 ${p1}\n`);
console.table(rows);
process.stdout.write("毎朝、前日までの予定分を完了として再計画。超過・日最大・変更量・月〜金の単位は分。変更量は日を移した分を一度だけ数える（未配置を含む）。\n");
process.stdout.write("余裕は月曜時点の調査・構成・執筆・推敲・骨子・資料の順で表示（日）。不足解消率は各朝に不足が消えた案の数÷全提案数。提案なし・未対応は —。提案は実行に反映しない。\n");
