import { z } from "zod";
import type { TaskWithSteps } from "../src/models";

const planArgs = z.object({
  p_task_id: z.uuid(),
  p_done_minutes: z.number().int(),
  p_plan: z.object({
    kind: z.string(), quantity: z.number().int(), estimate_minutes: z.number().int(),
    estimate_source: z.enum(["table", "llm", "stated"]), estimate_scale: z.number().nullable(),
    load: z.enum(["light", "normal", "heavy"]), goal: z.string(),
    phases: z.array(z.object({
      key: z.string(), title: z.string(), todo: z.string(), minutes: z.number().int(), base_minutes: z.number().int(),
      load: z.enum(["light", "normal", "heavy"]), position: z.number().int(), skipped: z.boolean(),
    })),
    steps: z.array(z.object({ phase_key: z.string(), title: z.string(), minutes: z.number().int() })),
  }),
});

/** fm_replace_task_plan の振る舞いを写す。完了した歩の合計が合わなければ conflict、タスクが無ければ null。 */
export function fakeReplaceTaskPlan(task: TaskWithSteps | undefined, body: unknown) {
  const { p_done_minutes: doneMinutes, p_plan: plan } = planArgs.parse(body);
  if (!task) return null;
  const done = task.fm_task_steps.filter((step) => step.done_at !== null);
  if (done.reduce((sum, step) => sum + step.minutes, 0) !== doneMinutes) return { conflict: true };

  for (const phase of plan.phases) {
    const existing = task.fm_task_phases.find((row) => row.phase_key === phase.key);
    const row = {
      id: existing?.id ?? crypto.randomUUID(), task_id: task.id, phase_key: phase.key, title: phase.title, todo: phase.todo,
      minutes: phase.minutes, base_minutes: phase.base_minutes, load: phase.load, position: phase.position, skipped: phase.skipped,
    };
    task.fm_task_phases = [...task.fm_task_phases.filter((item) => item !== existing), row];
  }
  task.fm_task_phases = task.fm_task_phases.filter((phase) =>
    plan.phases.some((item) => item.key === phase.phase_key) || done.some((step) => step.phase_id === phase.id));
  const firstPosition = done.length ? Math.max(...done.map((step) => step.position)) + 1 : 0;
  const inserted = plan.steps.map((step, index) => ({
    id: crypto.randomUUID(), task_id: task.id, title: step.title, minutes: step.minutes, position: firstPosition + index,
    done_at: null, phase_id: task.fm_task_phases.find((phase) => phase.phase_key === step.phase_key)?.id ?? null,
  }));
  task.fm_task_steps = [...done, ...inserted];
  Object.assign(task, {
    kind: plan.kind, quantity: plan.quantity, estimate_minutes: plan.estimate_minutes, estimate_source: plan.estimate_source,
    estimate_scale: plan.estimate_scale, load: plan.load, decompose_failed: false,
    goal: task.goal === "" ? plan.goal : task.goal,
  });
  return { steps: inserted.length };
}
