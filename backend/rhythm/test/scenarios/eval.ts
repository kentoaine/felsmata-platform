import { ok } from "node:assert/strict";
import { legacyCapacity, projectSchedule, projectWork } from "../../src/index.js";
import { baseline, beforeP4, loadBaseline, loadBeforeP4, loadP1, p1 } from "./baseline.js";
import { checkLegacy, compareLegacy, inversions } from "./comparisons.js";
import { currentWeek, original, replay, scenarios } from "./friday.js";

function row(name: string, result: ReturnType<typeof replay> | ReturnType<typeof currentWeek>) {
  const { metrics } = result;
  const rate = "shortTasks" in result && result.shortTasks
    ? `${(100 * result.solvedTasks / result.shortTasks).toFixed(1)}% (${String(result.solvedTasks)}/${String(result.shortTasks)})` : "—";
  return {
    条件: name, 締切: metrics.onTime ? "達成" : "未達", 未完: metrics.unfinished, 余白超過: metrics.buffer,
    低余力日の重作業: metrics.heavyOnLowDays,
    日最大: metrics.peak, 締切前24時間: (100 * metrics.share).toFixed(1) + "%",
    変更量: metrics.changes, うち未配置増減: metrics.unplacedChanges, "月〜金": metrics.daily.join("/"),
    工程の余裕: "slack" in result ? result.slack.map(d => d === null ? "未配置" : String(d)).join("/") : "—",
    完全解消率: rate, 部分改善案: "partialOffers" in result ? result.partialOffers : "—",
  };
}

const legacy = loadBaseline();
const before = replay(legacy, undefined, original);
const legacyWeek = replay((input, rest) => {
  const days = input.days.map((day, i) => ({ ...day, capacity: legacyCapacity({ rest: i === 0 ? rest : "unknown" }) }));
  const plan = { ...input, days };
  const result = projectSchedule(plan);
  checkLegacy(plan, result, input.date);
  return result;
}, undefined, original);

const previous = loadP1();
const reference = loadBeforeP4();
const rows = [row("main 旧条件", before), row("修正後 旧入力", legacyWeek)];
for (const scenario of [original, ...scenarios]) {
  const old = replay(previous, undefined, scenario);
  const current = currentWeek(scenario);
  if (scenario === original || scenario === scenarios[0]) ok(current.metrics.onTime && current.metrics.share < before.metrics.share);
  rows.push(row("P1 " + scenario.name, old), row("修正前 " + scenario.name, currentWeek(scenario, reference)),
    row("修正後 " + scenario.name, current));
}
process.stdout.write(`比較元 main ${baseline}、P1 ${p1}、修正前 ${beforeP4}\n`);
console.table(rows);
process.stdout.write("平穏な週を除き、水曜に余力が下がり木曜朝に予定が増える。旧条件だけ木曜に負債を解消。火曜中断は60分で止め、残りを翌朝に回す。\n");
process.stdout.write("金曜17時締切。複数締切では火曜9時までの聞き取りを追加。月曜9時の開始に合意し、気の重い準備と分割できない面談を含む。\n");
process.stdout.write("締切前24時間の割合は総必要分数が分母。未完の分数と併読する。低余力日は点数なしでも同じ条件で判定し、頭か体の負荷3の作業を数える。\n");
process.stdout.write("作業量は分。変更量は日を移した分を一度だけ数え、未配置への出入りを内数で示す。main は翌日以降の余力の仮定も異なる。\n");
process.stdout.write("余裕は月曜時点の工程順（日）。完全解消率は週内に不足したタスクのうち、完全に解ける案が1度でも出た割合。不足なし・未対応は —。\n");
process.stdout.write("部分改善案は各朝に不足を減らせるが解消できない案の延べ件数。提案は実行に反映しない。\n");
const { total, changed, placement, blocksOnly, outlook, shortage, both, other, withOptions, withMilestones } = compareLegacy(legacy);
process.stdout.write(`旧入力${String(total)}件と旧条件の5日間で検査違反0件、ok・tightの締切までの未配置0件。\n`);
process.stdout.write(`旧入力${String(total)}件のうち既存の欄に差があるのは${String(changed)}件。` +
  `区分と不足が同じで配置が変わったもの${String(placement)}件（うち枠だけ${String(blocksOnly)}件）、` +
  `区分変更${String(outlook)}件、不足変更${String(shortage)}件` +
  `（うち両方${String(both)}件）、その他${String(other)}件。代替案あり${String(withOptions)}件、中間期限あり${String(withMilestones)}件。\n`);
process.stdout.write("各400件で中間期限の逆転を調べる。1工程でも該当した入力を1件と数える。\n");
console.table([true, false].flatMap(single => {
  const tasks = single ? "単一" : "複数";
  return [{ 条件: tasks + " 修正前", ...inversions(reference.projectWork, single) },
    { 条件: tasks + " 修正後", ...inversions(projectWork, single) }];
}));
