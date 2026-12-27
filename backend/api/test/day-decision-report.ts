import { localIso } from "@felsmata/rhythm";
import { buildDayPlan } from "../src/planning/day-plan";
import { scenes, studentDay } from "./planning/student-day";

for (const [time, rest] of scenes) {
  const input = studentDay(time, rest);
  const plan = await buildDayPlan(input);
  const { next, blocks, outlooks, usedMinutes, limitMinutes } = plan.decision;
  const clock = (ms: number) => localIso(ms, input.timeZone).slice(11, 16);
  process.stdout.write(JSON.stringify({
    time, rest, windDown: plan.windDownAt.slice(11, 16), next: next.kind, usedMinutes, limitMinutes,
    blocks: blocks.map(b => [clock(b.start), b.title, (b.end - b.start) / 60_000]),
    outlooks: outlooks.map(o => [o.taskId, o.outlook, o.shortageMinutes]),
  }) + "\n");
}
