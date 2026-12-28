import { equal, ok } from "node:assert/strict";
import { decideDay, legacyCapacity, type Demand, type EngineInput } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";
import { student } from "./student.js";

const clock = (time: number) => new Date(time + 9 * 60 * minute).toISOString().slice(11, 16);
const scenes = [[at(8), "usual"], [at(8), "very_short"], [at(15, 20), "very_short"],
  [at(21, 30), "very_short"], [at(8), "unknown"]] as const;
const examples = scenes.map(([now, rest]) => {
  const { blocks, next, outlooks, usedMinutes, limitMinutes } = decideDay(student(now, rest));
  return {
    now: clock(now), rest, next: next.kind, usedMinutes, limitMinutes,
    outlooks: outlooks.map(o => [o.taskId, o.outlook, o.shortageMinutes]),
    blocks: blocks.map(b => [clock(b.start), b.title, (b.end - b.start) / minute, b.reasons.map(r => r.kind)]),
  };
});

const horizon = process.argv.includes("--six-weeks") ? 43 : 14;
const scenario = process.argv.includes("--overloaded") ? "overloaded" : process.argv.includes("--competing") ? "competing" : "standard";

function workload(index: number): EngineInput {
  if (scenario === "overloaded") {
    const tasks = Array.from({ length: 30 }, (_, i) => {
      const id = "t" + String(i);
      return task(id, at(17, 5 * (i % 2)), { ...action(id, 30), splittable: false, aiAssist: "prep" });
    });
    return input({ now: at(9), days: Array.from({ length: horizon }, (_, i) => day(i)), tasks });
  }
  const days = Array.from({ length: horizon }, (_, i) => day(i, {
    capacity: legacyCapacity({ rest: i ? "unknown" : index % 2 ? "very_short" : "usual" }),
    free: [window(at(8, 0, i), 230), window(at(13, 0, i), 270), window(at(18, 30, i), 210)],
  }));
  const tasks = Array.from({ length: 30 }, (_, i) => {
    const id = "t" + String(i);
    const need: Demand = i % 3 === 0 ? 3 : i % 3 === 1 ? 2 : 1;
    const a = action(id, 25 + 10 * (i % 5), need);
    a.splittable = i % 4 !== 0;
    if (i % 5 === 0) a.aiAssist = "prep";
    const offset = Math.round((i % 14) * (horizon - 1) / 13);
    return task(id, at(16 + i % 4, 0, offset), a);
  });
  if (scenario === "competing") {
    days[0] = day(0, { freeMinutes: 300, free: [
      window(at(9), 15), window(at(9, 30), 10), window(at(10), 25), window(at(10, 40), 35), window(at(11, 30), 25),
    ] });
    tasks[0] = task("a", at(10, 25), action("a"));
    tasks[1] = task("b", at(11, 10), { ...action("b"), splittable: false });
    tasks[2] = task("c", at(11, 55), { ...action("c", 35), splittable: false });
    return input({ now: at(8, 5 * index), days, tasks });
  }
  return input({ now: at(8, 5 * index), days, tasks,
    agreed: [{ actionId: "t20", start: at(13), minutes: 45 }],
    declined: [{ actionId: "t10", until: at(10) }],
    times: { 3: { suits: [window(at(9), 90)], avoid: [window(at(14), 60)] } },
    ease: index % 3 ? {} : { lighterUntil: at(10) },
  });
}

const inputs = Array.from({ length: 10 }, (_, i) => workload(i));
const results = [];
for (let run = 0; run <= 5; run++) {
  const times: number[] = [];
  let count = 0;
  for (let round = 0; round < 10; round++) {
    for (const plan of inputs) {
      const start = performance.now();
      const result = decideDay(plan);
      times.push(performance.now() - start);
      equal(result.outlooks.length, 30);
      ok(result.blocks.length > 0);
      equal(result.usedMinutes, result.blocks.reduce((sum, b) => sum + (b.end - b.start) / minute, 0));
      if (scenario === "overloaded") {
        equal(result.blocks.length, 12);
        equal(result.usedMinutes, 360);
        equal(result.outlooks.filter(o => o.todayMinutes === 0).length, 18);
      }
      if (scenario === "competing") {
        equal(result.blocks.slice(0, 4).map(b => b.taskId).join(","), "a,a,b,c");
        equal(result.blocks[3]?.end, at(11, 15));
        ok(result.outlooks.slice(0, 3).every(o => o.shortageMinutes === 0));
      }
      count += result.blocks.length;
    }
  }
  if (run === 0) continue;
  times.sort((a, b) => a - b);
  const lower = times[49], upper = times[50], p95 = times[94], max = times.at(-1);
  ok(lower !== undefined && upper !== undefined && p95 !== undefined && max !== undefined);
  results.push({ run, decisions: times.length, blocks: count, median: (lower + upper) / 2, p95, max });
}
process.stdout.write(JSON.stringify({ examples, horizon, scenario, milliseconds: results }) + "\n");
ok(results.every(r => r.p95 <= 150), `30行動・${String(horizon)}日の処理時間の95パーセンタイルが150msを超えました`);
