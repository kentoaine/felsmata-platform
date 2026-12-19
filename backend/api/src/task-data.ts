import type { Db } from "./db";
import { HttpError } from "./http";
import { nodeRow, planningFields, planningNode, planningTask, taskWithTree } from "./models";

const relations = "*,fm_task_steps(*),fm_task_phases(*)";
const order = "fm_task_steps.order=position.asc&fm_task_phases.order=position.asc";
export const taskMaterials = "origin:fm_task_origins(kind,label,excerpt,url),preps:fm_task_preps(node_id,summary,links,updated_at)";
export const prepOrder = "preps.order=node_id.asc.nullsfirst";
const nodeFields = Object.keys(nodeRow.shape).join(",");

const planningRelations = [Object.keys(planningFields.shape).join(","),
  "fm_task_steps(id,title,position,phase_id,done_at)", "fm_task_phases(id,load)",
  `fm_task_nodes(${Object.keys(planningNode.shape).join(",")})`].join(",");
const activeTree = "fm_task_nodes.archived_at=is.null&fm_task_nodes.order=position.asc,id.asc";

export function listTasks(db: Db, filter: string) {
  return db.select("fm_tasks", `select=${planningRelations}&${order}&${activeTree}&${filter}`
    + "&order=due_at.asc.nullslast,created_at.asc,id.asc", planningTask);
}

export function listTaskTrees(db: Db, filter: string) {
  return db.select("fm_tasks",
    `select=${relations},fm_task_nodes(${nodeFields}),${taskMaterials}&${prepOrder}&${order}&${activeTree}&${filter}`,
    taskWithTree);
}

export async function oneTask(db: Db, taskId: string) {
  const [task] = await listTaskTrees(db, `id=eq.${taskId}`);
  if (!task) throw new HttpError(404, "task_not_found");
  return task;
}
