import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Db } from "../src/db";
import { listTaskTrees } from "../src/task-data";
import { fakeNode, project } from "./fake-task-tree";
import { now, setup, slides, taskRow } from "./task-tree-api";

// 0.2.0 の APIModels.swift が読む TaskDTO、StepDTO、PhaseDTO。新しい項目は読み飛ばす。
const date = z.iso.datetime({ offset: true });
const oldTask = z.object({
  id: z.uuid(), category_id: z.uuid().nullish(), title: z.string(), goal: z.string(), due_at: date.nullish(),
  planned_at: date.nullish(), load: z.string(), status: z.string(), source: z.string(), created_at: date,
  completed_at: date.nullish(), decompose_failed: z.boolean().nullish(), kind: z.string().nullish(),
  quantity: z.int().nullish(), estimate_minutes: z.int().nullish(), estimate_source: z.string().nullish(),
  fm_task_steps: z.object({
    id: z.uuid(), task_id: z.uuid(), title: z.string(), minutes: z.int().min(1).max(25),
    position: z.int(), done_at: date.nullish(), phase_id: z.uuid().nullish(),
  }).array(),
  fm_task_phases: z.object({
    id: z.uuid(), task_id: z.uuid(), phase_key: z.string(), title: z.string(), todo: z.string(),
    minutes: z.int(), base_minutes: z.int(), load: z.string(), position: z.int(), skipped: z.boolean(),
  }).array(),
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("iOS 0.2.0 のタスク応答", () => {
  it("登録・一覧・詳細のどれでも、ゴールを除く同じ UUID の行動だけが 25 分の一歩になる", async () => {
    const state = setup({ answer: slides });
    const created: unknown = await (await state.post("/tasks", { title: "発表の資料", kind: "slides", quantity: 4 })).json();
    const old = oldTask.parse(created);
    const row = state.rows[0];
    if (!row) throw new Error("missing task");
    const list = await (await state.send("/tasks", "GET")).json<{ tasks: unknown[] }>();
    const detail: unknown = await (await state.send(`/tasks/${old.id}`, "GET")).json();
    for (const task of [created, list.tasks[0], detail]) {
      const decoded = oldTask.parse(task);
      expect(decoded).toEqual(old);
      expect(decoded.fm_task_steps).toEqual(row.fm_task_nodes.filter(node => node.is_action).map((node, position) => ({
        id: node.id, task_id: old.id, title: node.title, minutes: 25, position, phase_id: null, done_at: null,
      })));
      expect(decoded.fm_task_phases).toEqual([]);
      expect(task).toMatchObject({ fm_task_nodes: row.fm_task_nodes });
      expect(JSON.stringify(task)).not.toMatch(/started_at|actual_seconds|goal_ids|end_reason|paused_seconds|timed_action_count/u);
    }
  });

  it("移行済みの工程と完了した一歩は従来の列と型を保持する", async () => {
    const row = taskRow({ status: "done", completed_at: now, kind: "slides" });
    const parent = fakeNode(row, "構成", { is_action: false, phase_key: "outline", done_criteria: "順序が決まる", done_at: now });
    fakeNode(row, "題名を決める", { parent_id: parent.id, done_at: now });
    row.fm_task_phases.push({
      id: parent.id, task_id: row.id, phase_key: "outline", title: "構成", todo: "順序が決まる",
      minutes: 25, base_minutes: 20, load: "heavy", position: 0, skipped: false,
    });
    project(row);
    const state = setup({ rows: [row] });
    const list = await (await state.send("/tasks", "GET")).json<{ tasks: unknown[] }>();
    const decoded = oldTask.parse(list.tasks[0]);
    expect(decoded.fm_task_phases).toEqual(row.fm_task_phases);
    expect(decoded.fm_task_steps).toEqual(row.fm_task_steps);
    expect(decoded.fm_task_steps[0]?.phase_id).toBe(parent.id);
    expect(decoded.completed_at).toBe(now);
    expect((await state.send(`/tasks/${crypto.randomUUID()}`, "GET")).status).toBe(404);
  });

  it("退避した節を取得せず、一歩・工程の順番を指定し、個人の識別子や実績など余分な列は返さない", async () => {
    const row = taskRow();
    const node = fakeNode(row, "確認する");
    project(row);
    const db = new Db("https://example.invalid", "", "", (url) => {
      const q = new URL(url).searchParams;
      expect(q.get("select")).toContain("fm_task_steps(*),fm_task_phases(*),fm_task_nodes(");
      expect(q.get("select")).not.toContain("started_at");
      expect(q.get("fm_task_steps.order")).toBe("position.asc");
      expect(q.get("fm_task_phases.order")).toBe("position.asc");
      expect(q.get("fm_task_nodes.archived_at")).toBe("is.null");
      expect(q.get("fm_task_nodes.order")).toBe("position.asc,id.asc");
      return Promise.resolve(Response.json([{
        ...row, fm_prep_requests: [{ result: "旧資料" }], fm_task_nodes: [{ ...node, started_at: now, user_id: crypto.randomUUID() }],
      }]));
    });
    expect(await listTaskTrees(db, "status=eq.open")).toEqual([row]);
  });
});
