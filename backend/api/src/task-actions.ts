import { pendingActions } from "@felsmata/rhythm";
import type { PlanningTask } from "./models";

interface TaskAction {
  id: string;
  title: string;
  phase_id?: string | null;
  provisional?: boolean;
}

/** 木を取得したときは空の木・全完了にも旧投影から行動を復活させない。 */
export function taskActions(task: PlanningTask): TaskAction[] {
  if (task.fm_task_nodes) {
    const phases = new Map(task.fm_task_steps.map(step => [step.id, step.phase_id]));
    return pendingActions(task.fm_task_nodes).map(node => ({ id: node.id, title: node.title, phase_id: phases.get(node.id) }));
  }
  if (!task.fm_task_steps.length) return [{ id: task.id, title: task.title, provisional: true }];
  return task.fm_task_steps.filter(step => !step.done_at).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id, "en"))
    .map(({ id, title, phase_id }) => ({ id, title, phase_id }));
}

export function stepLoad(task: PlanningTask, step: Pick<TaskAction, "phase_id">): PlanningTask["load"] {
  return task.fm_task_phases.find(phase => phase.id === step.phase_id)?.load ?? task.load;
}
