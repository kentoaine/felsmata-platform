import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { loadGroupConditions } from "../group-conditions";
import { checkListLimit, groupFilter, groupParam, noStore, one, validate } from "../group-http";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory-background";
import { suggestDistribution } from "../task-distribution";

const uuid = z.uuid();
const itemParam = groupParam.extend({ id: uuid });
const statuses = z.enum(["todo", "doing", "done"]);
const scopes = z.enum(["personal", "team"]);
const date = z.iso.date().nullable();
const timestamp = z.iso.datetime({ offset: true });
const typeFields = z.strictObject({
  name: z.string().trim().min(1).max(40),
  color_token: z.enum(["lavender", "blue", "action", "text-2", "magenta"]).optional(),
  position: z.int32().optional(),
});
const typeRow = z.object({ id: uuid, group_id: uuid, name: z.string(), color_token: z.string(), position: z.int32() });
const taskFields = z.strictObject({
  title: z.string().trim().regex(/^.{1,120}$/su),
  type_id: uuid.optional(), status: statuses.optional(), start_at: date.optional(), due_at: date.optional(),
});
const taskRow = z.object({
  id: uuid, group_id: uuid, title: z.string(), scope: scopes, type_id: uuid, status: statuses,
  start_at: date, due_at: date, created_by: uuid, created_at: timestamp, completed_at: timestamp.nullable(),
});
const assignee = z.strictObject({ user_id: uuid });
const assignment = assignee.extend({ if_unassigned: z.boolean().optional() });
const openTask = z.strictObject({ id: uuid, due_at: date, assignments: z.array(assignee) });
const distribution = z.strictObject({
  suggestions: z.array(z.discriminatedUnion("reason", [
    z.strictObject({ task_id: uuid, user_id: uuid, reason: z.literal("fewest_tasks") }),
    z.strictObject({ task_id: uuid, user_id: z.null(), reason: z.literal("no_candidate") }),
  ])),
});
const shareTask = z.strictObject({ fm_task_id: uuid });
const taskLink = shareTask.extend({ direction: z.enum(["to_group", "to_felsmata"]) });
const taskListRow = taskRow.extend({ assignments: z.array(assignee), links: z.array(taskLink) });
const taskQuery = z.strictObject({
  scope: scopes.optional(), type_id: uuid.optional(), status: statuses.optional(),
  assignee: z.union([uuid, z.literal("none")]).optional(),
});
const nonempty = (patch: object) => Object.keys(patch).length > 0;
const ordered = ({ start_at, due_at }: { start_at?: string | null; due_at?: string | null }) =>
  !start_at || !due_at || start_at <= due_at;
const taskCreate = taskFields.extend({ scope: scopes }).refine(ordered);
const taskPatch = taskFields.partial().refine(nonempty).refine(ordered);

function itemFilter({ groupId, id }: z.infer<typeof itemParam>) {
  return `${groupFilter(groupId)}&id=eq.${id}`;
}

async function updateTask(db: Db, params: z.infer<typeof itemParam>, patch: z.infer<typeof taskPatch>) {
  return one(await db.update("fm_group_tasks", itemFilter(params), patch, taskRow));
}

export const groupTasks = new Hono<AppEnv>()
  .get("/:groupId/task-types", validate("param", groupParam), async (c) => {
    const filter = groupFilter(c.req.valid("param").groupId);
    return c.json({ types: await c.var.db.select("fm_group_task_types", `${filter}&order=position.asc,id.asc`, typeRow) });
  })
  .post("/:groupId/task-types", validate("param", groupParam), validate("json", typeFields), async (c) => {
    const values = { ...c.req.valid("json"), group_id: c.req.valid("param").groupId };
    return c.json(one(await c.var.db.insert("fm_group_task_types", values, typeRow)), 201);
  })
  .patch("/:groupId/task-types/:id", validate("param", itemParam), validate("json", typeFields.partial().refine(nonempty)), async (c) => {
    const rows = await c.var.db.update("fm_group_task_types", itemFilter(c.req.valid("param")), c.req.valid("json"), typeRow);
    return c.json(one(rows));
  })
  .delete("/:groupId/task-types/:id", validate("param", itemParam), async (c) => {
    await c.var.db.remove("fm_group_task_types", itemFilter(c.req.valid("param")), "id");
    return c.body(null, 204);
  })
  .get("/:groupId/tasks", validate("param", groupParam), validate("query", taskQuery), async (c) => {
    const { assignee: user, ...fields } = c.req.valid("query");
    const filters = [groupFilter(c.req.valid("param").groupId), `links.user_id=eq.${c.var.user.userId}`];
    for (const [column, value] of Object.entries(fields)) filters.push(`${column}=eq.${value}`);
    let select = "*,assignments:fm_group_task_assignments(user_id),links:fm_group_task_links(fm_task_id,direction)";
    if (user === "none") filters.push("assignments=is.null");
    else if (user) {
      // 一致する担当で親を絞り、表示用の assignments には全員を残す。
      select += ",matched:fm_group_task_assignments!inner()";
      filters.push(`matched.user_id=eq.${user}`);
    }
    const query = `select=${select}&${filters.join("&")}&order=created_at.asc,id.asc`;
    const rows = await c.var.db.select("fm_group_tasks", query, taskListRow);
    return c.json({ tasks: rows.map(({ links: [link], ...task }) => ({
      ...task, linked_fm_task_id: link?.fm_task_id ?? null, linked_direction: link?.direction ?? null,
    })) });
  })
  .get("/:groupId/tasks/distribution", noStore, validate("param", groupParam), async (c) => {
    const { groupId } = c.req.valid("param");
    // 共有関数は担当の追加と同じ fm_group_role(group_id, true) を確かめ、在籍中の全員を返す。
    const members = await loadGroupConditions(c.var.db, groupId);
    checkListLimit(members);
    const query = "select=id,due_at,assignments:fm_group_task_assignments(user_id)"
      + `&${groupFilter(groupId)}&scope=eq.team&status=in.(todo,doing)&order=id.asc`;
    const tasks = await c.var.db.selectAll("fm_group_tasks", query, openTask);
    const suggestions = suggestDistribution(tasks, members.map(member => ({
      user_id: member.user_id, level: member.state === "shared" ? member.level : null,
    })));
    return c.json(distribution.parse({ suggestions }));
  })
  .post("/:groupId/task-links", validate("param", groupParam), validate("json", shareTask), async (c) => {
    const { groupId } = c.req.valid("param");
    const id = await c.var.db.rpc("fm_group_share_task", {
      p_group_id: groupId, p_fm_task_id: c.req.valid("json").fm_task_id,
    }, uuid);
    const rows = await c.var.db.select("fm_group_tasks", `${itemFilter({ groupId, id })}&select=id`, z.object({ id: uuid }));
    if (!rows.length) throw new HttpError(409, "already_shared_to_another_group");
    return c.json({ group_task_id: id }, 201);
  })
  .delete("/:groupId/task-links/:groupTaskId", validate("param", groupParam.extend({ groupTaskId: uuid })), async (c) => {
    await c.var.db.rpc("fm_group_unshare_task", { p_group_task_id: c.req.valid("param").groupTaskId }, z.unknown());
    return c.body(null, 204);
  })
  .post("/:groupId/tasks", validate("param", groupParam), validate("json", taskCreate), async (c) => {
    const values = { ...c.req.valid("json"), group_id: c.req.valid("param").groupId };
    return c.json(one(await c.var.db.insert("fm_group_tasks", values, taskRow)), 201);
  })
  .post("/:groupId/tasks/:id/plan", validate("param", itemParam), async (c) => {
    const params = c.req.valid("param");
    one(await c.var.db.select("fm_group_tasks", `${itemFilter(params)}&select=id`, z.object({ id: uuid })));
    const id = await c.var.db.rpc("fm_group_plan_task", { p_group_task_id: params.id }, uuid);
    indexAfterSave(c);
    return c.json({ fm_task_id: id }, 201);
  })
  .patch("/:groupId/tasks/:id", validate("param", itemParam), validate("json", taskPatch), async (c) =>
    c.json(await updateTask(c.var.db, c.req.valid("param"), c.req.valid("json"))))
  .patch("/:groupId/tasks/:id/status", validate("param", itemParam), validate("json", z.strictObject({ status: statuses })), async (c) =>
    c.json(await updateTask(c.var.db, c.req.valid("param"), c.req.valid("json"))))
  .delete("/:groupId/tasks/:id", validate("param", itemParam), async (c) => {
    await c.var.db.remove("fm_group_tasks", itemFilter(c.req.valid("param")), "id");
    return c.body(null, 204);
  })
  .post("/:groupId/tasks/:id/assignments", validate("param", itemParam), validate("json", assignment), async (c) => {
    const { groupId, id } = c.req.valid("param");
    const { user_id, if_unassigned } = c.req.valid("json");
    await c.var.db.rpc("fm_group_assign_task", {
      p_group_id: groupId, p_task_id: id, p_user_id: user_id, p_if_unassigned: if_unassigned,
    }, z.unknown());
    return c.body(null, 204);
  })
  .delete("/:groupId/tasks/:id/assignments/:userId", validate("param", itemParam.extend({ userId: uuid })), async (c) => {
    const { groupId, id, userId } = c.req.valid("param");
    const filter = `team_group_id=eq.${groupId}&task_id=eq.${id}&user_id=eq.${userId}`;
    await c.var.db.remove("fm_group_task_assignments", filter, "task_id");
    return c.body(null, 204);
  });
