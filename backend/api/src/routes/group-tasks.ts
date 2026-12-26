import { localDate } from "@felsmata/rhythm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { groupFilter, groupParam, noStore, one, validate } from "../groups/group-http";
import { assignee, openTask, weeklyLoadWithTasks } from "../groups/group-load";
import { notifyTaskRequest } from "../groups/group-task-notices";
import { HttpError, withinDeadline } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { reviewActions, selectionReasons, suggestDistribution } from "../groups/task-distribution";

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
const assignment = assignee.extend({ if_unassigned: z.boolean().optional() });
const requestTask = assignee.extend({ id: uuid.toLowerCase() });
const requestReply = z.strictObject({ status: z.enum(["accepted", "declined", "withdrawn"]) });
const noQuery = validate("query", z.strictObject({}));
const distributionQuery = z.strictObject({ details: z.literal("1").optional() });
const people = z.array(uuid);
const taskPeople = z.array(z.strictObject({ task_id: uuid, user_ids: people }));
const distributionHistory = z.strictObject({
  accepted: z.array(z.strictObject({ user_id: uuid, count: z.int().positive() })), experienced: taskPeople,
});
const distribution = z.strictObject({
  suggestions: z.array(z.discriminatedUnion("reason", [
    z.strictObject({
      task_id: uuid, user_id: uuid, reason: z.literal("fewest_tasks"), reasons: z.array(z.enum(selectionReasons)).nonempty(),
      experienced_user_ids: people.optional(),
    }),
    z.strictObject({ task_id: uuid, user_id: z.null(), reason: z.literal("no_candidate"), experienced_user_ids: people.optional() }),
  ])),
  shortfall: z.strictObject({ count: z.int().positive(), actions: z.array(z.enum(reviewActions)).nonempty() }).optional(),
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

async function pendingRequests(db: Db, groupId: string, tasks: z.infer<typeof openTask>[]) {
  const available = new Set(tasks.filter(task => !task.assignments.length).map(task => task.id));
  if (!available.size) return;
  const row = z.strictObject({
    id: uuid, group_id: z.literal(groupId.toLowerCase()), task_id: uuid, requested_by: uuid, user_id: uuid, status: z.literal("pending"),
  });
  const query = `select=id,group_id,task_id,requested_by,user_id,status&${groupFilter(groupId)}&status=eq.pending&order=task_id.asc`;
  const rows = await withinDeadline(3000, signal => db.selectAll("fm_group_task_requests", query, row, signal));
  return rows?.filter(item => available.has(item.task_id)) ?? null;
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
  .get("/:groupId/tasks", noStore, validate("param", groupParam), validate("query", taskQuery), async (c) => {
    const { groupId } = c.req.valid("param");
    const { assignee: user, ...fields } = c.req.valid("query");
    const filters = [groupFilter(groupId), `links.user_id=eq.${c.var.user.userId}`];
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
    const requests = await pendingRequests(c.var.db, groupId, rows.filter(t => t.scope === "team" && t.status !== "done"));
    return c.json({ requests, tasks: rows.map(({ links: [link], ...task }) => ({
      ...task, linked_fm_task_id: link?.fm_task_id ?? null, linked_direction: link?.direction ?? null,
    })) });
  })
  .get("/:groupId/tasks/distribution", noStore, validate("param", groupParam), validate("query", distributionQuery), async (c) => {
    const { groupId } = c.req.valid("param");
    const zone = c.env.TIME_ZONE;
    const load = await weeklyLoadWithTasks(c.var.db, groupId, localDate(Date.now(), zone), zone);
    const [requests, options, { accepted, experienced }] = await Promise.all([
      pendingRequests(c.var.db, groupId, load.tasks),
      c.var.db.rpc("fm_group_request_options", { p_group_id: groupId }, taskPeople),
      c.var.db.rpc("fm_group_distribution_history", { p_group_id: groupId }, distributionHistory),
    ]);
    if (requests === null) throw new HttpError(503, "requests_unavailable");
    const available = new Map(options.map(option => [option.task_id, new Set(option.user_ids)]));
    const result = distribution.parse(suggestDistribution(load, requests ?? [], available, {
      accepted: new Map(accepted.map(({ user_id, count }) => [user_id, count])),
      experienced: new Map(experienced.map(({ task_id, user_ids }) => [task_id, user_ids])),
    }));
    if (c.req.valid("query").details) return c.json(result);
    return c.json({ suggestions: result.suggestions.map(({ task_id, user_id, reason }) => ({ task_id, user_id, reason })) });
  })
  .post("/:groupId/tasks/:id/requests", noStore, noQuery, validate("param", itemParam), validate("json", requestTask), async c => {
    const { success } = await c.env.GROUP_LIMITER.limit({ key: `task-request:${c.var.user.userId}` });
    if (!success) throw new HttpError(429, "rate_limited");
    const { groupId, id } = c.req.valid("param");
    const { user_id, id: requestId } = c.req.valid("json");
    await c.var.db.rpc("fm_group_request_task", {
      p_group_id: groupId, p_task_id: id, p_user_id: user_id, p_request_id: requestId,
    }, z.literal(requestId));
    notifyTaskRequest(c, groupId, requestId);
    return c.json({ id: requestId, status: "pending" }, 201);
  })
  .patch("/:groupId/tasks/:id/requests/:requestId", noStore, noQuery, validate("param", itemParam.extend({ requestId: uuid })),
    validate("json", requestReply), async c => {
      const { groupId, id, requestId } = c.req.valid("param");
      const { status } = c.req.valid("json");
      await c.var.db.rpc("fm_group_resolve_task_request", {
        p_group_id: groupId, p_task_id: id, p_request_id: requestId, p_status: status,
      }, z.literal(status));
      return c.json({ id: requestId, status });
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
