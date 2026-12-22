import { equal, ok } from "node:assert/strict";
import { decideDay, type Demand, type EngineInput } from "../../src/index.js";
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

function workload(index: number): EngineInput {
  const days = Array.from({ length: 14 }, (_, i) => day(i, {
    rest: index % 2 ? "very_short" : "usual",
    free: [window(at(8, 0, i), 230), window(at(13, 0, i), 270), window(at(18, 30, i), 210)],
  }));
  const tasks = Array.from({ length: 30 }, (_, i) => {
    const id = "t" + String(i);
    const need: Demand = i % 3 === 0 ? 3 : i % 3 === 1 ? 2 : 1;
    const a = action(id, 25 + 10 * (i % 5), need);
    a.splittable = i % 4 !== 0;
    if (i % 5 === 0) a.aiAssist = "prep";
    return task(id, at(16 + i % 4, 0, i % 14), a);
  });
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
      count += result.blocks.length;
    }
  }
  if (run === 0) continue;
  times.sort((a, b) => a - b);
  const lower = times[49], upper = times[50], p95 = times[94], max = times.at(-1);
  ok(lower !== undefined && upper !== undefined && p95 !== undefined && max !== undefined);
  results.push({ run, decisions: times.length, blocks: count, median: (lower + upper) / 2, p95, max });
}
process.stdout.write(JSON.stringify({ examples, milliseconds: results }) + "\n");
ok(results.every(r => r.max < 10), "30行動・14日の処理時間が10ms以上です");
