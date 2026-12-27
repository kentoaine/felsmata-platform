import { assert } from "vitest";
import { prepareCall, type CallSession } from "../../../src/calls/brain/call-brain-session";
import type { CallContextInput } from "../../../src/calls/call-context";
import { buildDayPlan } from "../../../src/planning/day-plan";
import { fakeNode } from "../../tasks/fake-task-tree";
import { instant, studentDay } from "../../planning/student-day";
import { taskRow } from "../../tasks/task-tree-api";

export async function exampleCallDay() {
  const task = taskRow({ title: "原稿", load: "light", due_at: instant("09:55") });
  const node = fakeNode(task, "図を選ぶ", { minutes: 20, minutes_source: "stated", splittable: false });
  const input = {
    ...studentDay("09:00", "usual"), tasks: [task], events: [{ title: "非公開の用件", start: instant("10:00"), end: instant("11:00") }],
    future: { through: "2026-12-09", calendarChecked: true, busy: [] },
  };
  const plan = await buildDayPlan(input, "call");
  assert(plan.callProjection);
  const projection = plan.callProjection;
  const context: CallContextInput = {
    ...input, plan, kind: "manual", categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  };
  return { projection, task, node, events: input.events, context };
}

export async function exampleSession(): Promise<CallSession> {
  const { context, projection } = await exampleCallDay();
  const prepared = prepareCall(context, { opening: "聞いとるよ。", source: projection, custom: true });
  return { ...prepared, callId: crypto.randomUUID(), userId: crypto.randomUUID(),
    startedAt: Date.now(), expiresAt: Date.now() + 900_000 };
}
