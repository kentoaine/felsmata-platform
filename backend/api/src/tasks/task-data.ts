import { z } from "zod";
import type { Db } from "../db";
import { HttpError } from "../http";
import { preparationSession } from "../mcp/mcp-content";
import { nodeRow, planningFields, planningNode, planningTask, taskQuestionRow, taskRow, taskWithTree } from "../models";

const relations = "*,fm_task_steps(*),fm_task_phases(*)";
const order = "fm_task_steps.order=position.asc&fm_task_phases.order=position.asc";
const nodeFields = Object.keys(nodeRow.shape).join(",");

const planningRelations = [Object.keys(planningFields.shape).join(","),
  "fm_task_steps(id,title,position,phase_id,done_at)", "fm_task_phases(id,load)", "fm_task_preparations(node_id)",
  `fm_task_nodes(${Object.keys(planningNode.shape).join(",")})`].join(",");
const activeTree = "fm_task_nodes.archived_at=is.null&fm_task_nodes.order=position.asc,id.asc";
const origin = "origin:fm_task_origins(kind,label,excerpt,url)";
const openQuestions = `fm_task_questions(${Object.keys(taskQuestionRow.shape).join(",")})`;
const questionOrder = "fm_task_questions.closed_at=is.null&fm_task_questions.order=position.asc";

export function listTasks(db: Db, filter: string) {
  return db.select("fm_tasks", `select=${planningRelations},${openQuestions}&${order}&${activeTree}&${questionOrder}&fm_task_questions.asked_call_id=is.null&${filter}`
    + "&order=due_at.asc.nullslast,created_at.asc,id.asc", planningTask);
}

const callTask = taskRow.pick({
  id: true, title: true, status: true, goal: true, due_at: true, project: true, brief: true, source: true, origin: true,
}).extend({
  no_deadline_confirmed: z.boolean().optional(),
  fm_task_nodes: nodeRow.pick({ id: true, done_criteria: true }).array().optional(),
  fm_task_preparations: planningTask.shape.fm_task_preparations,
});
export type CallTask = z.infer<typeof callTask>;

export async function listCallTasks(db: Db) {
  const read = (project: boolean) => db.selectAll("fm_tasks",
    `select=id,title,status,goal,due_at,brief,source${project ? ",project,no_deadline_confirmed" : ""},origin:fm_task_origins(kind,label,excerpt),`
    + "fm_task_nodes(id,done_criteria),fm_task_preparations(node_id,summary)&origin.kind=eq.chat&origin.label=eq.初回の対話"
    + "&fm_task_nodes.archived_at=is.null&status=in.(open,inbox)&completed_at=is.null&order=due_at.asc.nullslast,created_at.asc,id.asc", callTask);
  try {
    return await read(true);
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== "database_error") throw error;
    return read(false);
  }
}

const preparationRow = z.object({
  node_id: z.uuid().nullable(), summary: z.string(), links: z.string().array(),
  session: preparationSession.nullish().catch(null),
});
const preparations = `fm_task_preparations(${Object.keys(preparationRow.shape).join(",")})`;
const storedTask = taskWithTree.extend({
  fm_task_preparations: preparationRow.array().default([]),
  fm_preparation_receipts: z.object({ node_id: z.uuid() }).array().default([]),
});

/** 接続した AI の下準備を行動ごとに添える。組み直しで無くなった行動の分は、タスク全体の下準備として残す。 */
function withPreparations({ fm_task_preparations: rows, fm_preparation_receipts: receipts, ...task }: z.infer<typeof storedTask>) {
  const received = new Set(receipts.map(row => row.node_id));
  const byNode = new Map(rows.map(row => [row.node_id, row]));
  const shown = (row?: z.infer<typeof preparationRow>) => row
    ? { preparation: { summary: row.summary, links: row.links, ...(row.session ? { session: row.session } : {}) } } : {};
  const nodeIds = new Set(task.fm_task_nodes.map(node => node.id));
  return {
    ...task,
    ...shown(byNode.get(null) ?? rows.find(row => row.node_id !== null && !nodeIds.has(row.node_id))),
    fm_task_nodes: task.fm_task_nodes.map(node => {
      const preparation = byNode.get(node.id);
      const pending = task.status === "open" && !task.completed_at && !node.done_at;
      const requested = node.is_action && node.prep_requested && (pending || preparation);
      const status = preparation ? "returned" : received.has(node.id) ? "received" : "requested";
      return { ...node, ...shown(preparation), ...(requested ? { prep_status: status } : {}) };
    }),
  };
}

export async function listTaskTrees(db: Db, filter: string) {
  const rows = await db.select("fm_tasks",
    `select=${relations},fm_task_nodes(${nodeFields}),${openQuestions},${origin},${preparations},fm_preparation_receipts(node_id)&${order}&${activeTree}&${questionOrder}&${filter}`,
    storedTask);
  return rows.map(withPreparations);
}

export async function oneTask(db: Db, taskId: string) {
  const [task] = await listTaskTrees(db, `id=eq.${taskId}`);
  if (!task) throw new HttpError(404, "task_not_found");
  return task;
}
