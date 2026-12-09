import { z } from "zod";
import { stepRow, taskRow, type TaskWithSteps } from "../src/models";

const replaceArgs = z.object({
  p_task_id: taskRow.shape.id,
  p_steps: stepRow.pick({ title: true, minutes: true }).array(),
  p_goal: taskRow.shape.goal,
  p_load: taskRow.shape.load,
});

export function fakeReplaceTaskSteps(tasks: TaskWithSteps[], body: unknown) {
  const args = replaceArgs.parse(body);
  const task = tasks.find((row) => row.id === args.p_task_id);
  if (!task) return [];

  const done = task.fm_task_steps.filter((step) => step.done_at !== null);
  const firstPosition = done.length ? Math.max(...done.map((step) => step.position)) + 1 : 0;
  const inserted = args.p_steps.map((step, index) => ({
    ...step, id: crypto.randomUUID(), task_id: task.id, position: firstPosition + index, done_at: null,
  }));
  task.fm_task_steps = [...done, ...inserted];
  if (task.goal === "") task.goal = args.p_goal;
  task.load = args.p_load;
  task.decompose_failed = false;
  return inserted;
}
