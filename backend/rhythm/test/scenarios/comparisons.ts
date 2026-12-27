import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  legacyCapacity, projectSchedule, verifyDecision, type DayDecision, type Demand, type EngineInput, type Projection,
} from "../../src/index.js";
import { action, at, day, input, minute, seededDraw, task, window } from "../day-engine/fixtures.js";
import { milestoneCase } from "../day-engine/milestone-cases.js";
import type { loadBaseline } from "./baseline.js";

function legacyCase(seed: number) {
  const draw = seededDraw(Math.imul(seed, 7919));
  const rest = (["unknown", "usual", "short", "very_short"] as const)[draw(4)];
  ok(rest);
  const days = Array.from({ length: 1 + draw(7) }, (_, i) => day(i, {
    capacity: legacyCapacity({ rest: i ? "unknown" : rest }),
    free: [window(at(9, 0, i), 15 + 5 * draw(28)), window(at(13, 0, i), 30 + 5 * draw(32)), window(at(19, 0, i), 45 + 5 * draw(30))],
  }));
  const need = (): Demand => ([1, 2, 3] as const)[draw(3)] ?? 1;
  const tasks = Array.from({ length: 1 + draw(5) }, (_, i) => {
    const id = "t" + String(i);
    const steps = Array.from({ length: 1 + draw(4) }, (_, j) => {
      const a = action(id, 10 + draw(15) * 5, need(), j);
      a.demand.emotional = need();
      a.goalId = id + "g" + String(j);
      a.splittable = !!draw(4);
      if (!draw(5)) {
        a.aiAssist = "prep";
        a.minutesSource = "table";
      }
      return a;
    });
    return task(id, draw(5) ? at(12 + draw(9), 0, draw(days.length)) : null, ...steps);
  });
  const first = tasks[0]?.actions[0];
  ok(first);
  const plan = input({
    now: at(8 + draw(9)), days, tasks, doneMinutesToday: 5 * draw(12),
    agreed: draw(4) ? [] : [{ actionId: first.id, start: at(13), minutes: first.minutes }],
    declined: draw(5) ? [] : [{ actionId: first.id, until: at(15) }],
  });
  return { rest, plan };
}

export function checkLegacy(plan: EngineInput, result: Projection, label: string) {
  deepStrictEqual(verifyDecision(plan, result), [], label);
  const blocks = [result.decision, ...result.futureDecisions].flatMap(d => d.blocks);
  for (const row of result.decision.outlooks) {
    if (row.outlook !== "ok" && row.outlook !== "tight") continue;
    const work = plan.tasks.find(t => t.id === row.taskId);
    ok(work && work.dueAt !== null, label);
    const until = Math.min(work.dueAt, work.workUntil ?? Infinity);
    for (const step of work.actions) {
      const placed: number = blocks.filter(b => b.taskId === work.id && b.actionId === step.id && b.end <= until)
        .reduce((sum, b) => sum + (b.end - b.start) / minute, 0);
      equal(placed, step.minutes, label + " " + step.id + " " + row.outlook);
    }
  }
}

export function compareLegacy(original: ReturnType<typeof loadBaseline>) {
  const counts = { total: 200, changed: 0, placement: 0, blocksOnly: 0, outlook: 0, shortage: 0, both: 0, other: 0 };
  let withOptions = 0, withMilestones = 0;
  const fields = ["blocks", "next", "bands", "restKnown", "outlooks", "held", "conflicts", "limitMinutes", "usedMinutes"] as const;
  for (let seed = 1; seed <= counts.total; seed++) {
    const { plan, rest } = legacyCase(seed);
    const before = original(plan, rest).decision;
    const after = projectSchedule(plan);
    checkLegacy(plan, after, "seed=" + String(seed));
    if (after.decision.alternatives.length) withOptions++;
    if (after.decision.milestones.length) withMilestones++;
    const changed = fields.filter(key => !isDeepStrictEqual(after.decision[key], before[key]));
    if (!changed.length) continue;
    counts.changed++;
    const prior = new Map(before.outlooks.map(o => [o.taskId, o]));
    const outlook = after.decision.outlooks.some(o => o.outlook !== prior.get(o.taskId)?.outlook);
    const shortage = after.decision.outlooks.some(o => o.shortageMinutes !== prior.get(o.taskId)?.shortageMinutes);
    if (outlook) counts.outlook++;
    if (shortage) counts.shortage++;
    if (outlook && shortage) counts.both++;
    if (changed.length === 1 && changed[0] === "blocks") counts.blocksOnly++;
    if (!outlook && !shortage) {
      if (changed.includes("blocks")) counts.placement++;
      else counts.other++;
    }
  }
  ok(withOptions > 0 && withMilestones > 0);
  return { ...counts, withOptions, withMilestones };
}

export function inversions(run: (input: EngineInput) => { decision: DayDecision }, single: boolean) {
  const earlierDue = { slack: 0, latest: 0 }, lowerCapacity = { slack: 0, latest: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const { original, earlier, reduced } = milestoneCase(seed, single);
    const before = run(original).decision.milestones;
    for (const [input, counts] of [[earlier, earlierDue], [reduced, lowerCapacity]] as const) {
      const after = run(input).decision.milestones;
      const pairs = before.map(a => {
        const b = after.find(m => m.taskId === a.taskId && m.goalId === a.goalId);
        ok(b, "seed=" + String(seed));
        return { a, b };
      });
      if (pairs.some(({ a, b }) => b.slackDays > a.slackDays)) counts.slack++;
      if (pairs.some(({ a, b }) => b.latestDay > a.latestDay)) counts.latest++;
    }
  }
  return {
    締切前倒しで余裕増: earlierDue.slack, 締切前倒しで中間期限後退: earlierDue.latest,
    余力低下で余裕増: lowerCapacity.slack, 余力低下で中間期限後退: lowerCapacity.latest,
  };
}
