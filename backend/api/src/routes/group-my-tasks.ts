import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";

const uuid = z.uuid();
const assignedRow = z.object({
  id: uuid,
  group_id: uuid,
  title: z.string(),
  status: z.enum(["todo", "doing", "done"]),
  due_at: z.iso.date().nullable(),
  group: z.object({ name: z.string() }),
  links: z.array(z.object({ fm_task_id: uuid })),
});

/**
 * 自分に割り当てられた、まだ終わっていないチームのタスク（全グループ）。iPhone が「チームから」を出すのに使う。
 * 個人の計画に入れたものは fm_task_id を持つ。入れるのは POST /:groupId/tasks/:id/plan。
 */
export const groupMyTasks = new Hono<AppEnv>()
  .get("/my-tasks", async (c) => {
    const me = c.var.user.userId;
    const select = "id,group_id,title,status,due_at,group:fm_group_groups!inner(name),mine:fm_group_task_assignments!inner(),"
      + "links:fm_group_task_links(fm_task_id)";
    const filters = [
      `mine.user_id=eq.${me}`, `links.user_id=eq.${me}`, "group.status=eq.active", "scope=eq.team", "status=neq.done",
    ];
    const rows = await c.var.db.select(
      "fm_group_tasks", `select=${select}&${filters.join("&")}&order=due_at.asc.nullslast,created_at.asc`, assignedRow,
    );
    return c.json({ tasks: rows.map(({ group, links: [link], ...task }) => ({
      ...task, group_name: group.name, fm_task_id: link?.fm_task_id ?? null,
    })) });
  });
