import { legacyCapacity, type Demand, type LegacyCapacityInput } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

function work(id: string, dueAt: number | null, need: Demand, titles: string[]) {
  return task(id, dueAt, ...titles.map((title, i) => ({ ...action(id, 25, need, i), title })));
}

export function student(now: number, rest: LegacyCapacityInput["rest"]) {
  const windDown = rest === "very_short" ? at(22, 30) : at(23);
  const today = day(0, {
    capacity: legacyCapacity({ rest }), windDown,
    free: [window(at(7, 30), 30), window(at(8, 20), 125), window(at(12, 30), 25), window(at(14, 40), 75),
      window(at(18, 10), 45), window(at(21, 10), 50)],
  });
  const future = Array.from({ length: 7 }, (_, i) => day(i + 1, {
    free: [
      window(at(8, 20, i + 1), 220), window(at(12, 30, i + 1), 330), window(at(18, 30, i + 1), 210),
    ],
  }));
  return input({
    now, days: [today, ...future],
    tasks: [
      work("A", at(17, 0, 1), 3, ["設問を確かめる", "資料を3件読む", "構成を書く", "本文前半", "本文後半", "見直して提出"]),
      work("B", at(13, 0, 4), 3, ["論文の図を読む", "見出しを並べる", "背景のページ", "結果のページ", "見直す"]),
      work("C", null, 1, ["返信を書く"]),
      work("D", at(23, 59, 7), 2, ["素材を確認", "カット", "テロップ", "書き出し"]),
    ],
  });
}
