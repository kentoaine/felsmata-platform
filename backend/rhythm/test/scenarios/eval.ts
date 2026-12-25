import { deepStrictEqual } from "node:assert/strict";
import { legacyCapacity, projectSchedule } from "../../src/index.js";
import { baseline, loadBaseline } from "./baseline.js";
import { currentWeek, replay } from "./friday.js";

function row(name: string, { metrics }: ReturnType<typeof currentWeek>) {
  return {
    エンジン: name, 締切: metrics.onTime ? "達成" : "未達", "就寝前の余白超過（分）": metrics.buffer,
    "1日の最大量（分）": metrics.peak, "締切前24時間": (100 * metrics.share).toFixed(1) + "%",
    "前日からの変更（分）": metrics.changes, "月〜金の分数": metrics.daily.join(" / "),
  };
}

const before = replay(loadBaseline());
const compatible = replay((input, rest) => projectSchedule({
  ...input, days: input.days.map((day, i) => ({ ...day, capacity: legacyCapacity({ rest: i === 0 ? rest : "unknown" }) })),
}));
deepStrictEqual(compatible, before);

process.stdout.write("金曜17時締切のレポート。水曜は睡眠短め、木曜朝に予定追加。比較元 origin/main " + baseline + "\n");
console.table([row("変更前", before), row("変更後", currentWeek())]);
process.stdout.write("毎朝、前日までの予定分を完了として再計画。変更量は行動ごとに別の日へ動かした分数の合計（未配置を含む）。\n");
