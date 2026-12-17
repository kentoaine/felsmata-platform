import type { Db } from "./db";
import { HttpError } from "./http";
import { nodeRow, taskWithSteps, taskWithTree } from "./models";

const relations = "*,fm_task_steps(*),fm_task_phases(*)";
const order = "fm_task_steps.order=position.asc&fm_task_phases.order=position.asc";
const nodeFields = Object.keys(nodeRow.shape).join(",");

// 配置計算・通話の候補には木の本文を読み込まない。
export function listTasks(db: Db, filter: string) {
  return db.select("fm_tasks", `select=${relations}&${order}&${filter}&order=due_at.asc.nullslast,created_at.asc`, taskWithSteps);
}

export function listTaskTrees(db: Db, filter: string) {
  return db.select("fm_tasks",
    `select=${relations},fm_task_nodes(${nodeFields})&${order}&fm_task_nodes.archived_at=is.null&fm_task_nodes.order=position.asc,id.asc&${filter}`,
    taskWithTree);
}

export async function oneTask(db: Db, taskId: string) {
  const [task] = await listTaskTrees(db, `id=eq.${taskId}`);
  if (!task) throw new HttpError(404, "task_not_found");
  return task;
}
