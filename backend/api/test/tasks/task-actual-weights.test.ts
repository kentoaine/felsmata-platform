import { estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeNode, project } from "./fake-task-tree";
import { fakeDb, request } from "../groups/group-request";
import { now, taskRow } from "./task-tree-api";

const callWeight = { kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call", updated_at: now };
const existing = { kind: "slides", phase_key: "@actuals", multiplier: 1.5, skip: false, source: "actuals", updated_at: now };

function setup() {
  const task = taskRow({ kind: "slides" });
  const step = fakeNode(task, "題を決める");
  project(task);
  const weights = [callWeight, existing];
  const db = fakeDb();
  db.mockImplementation(({ pathname, searchParams }, init) => {
    if (pathname.endsWith("/rpc/fm_complete_task")) {
      task.status = "done";
      task.completed_at = now;
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/rpc/fm_set_step_done")) {
      step.done_at = now;
      project(task);
      return Response.json(task.fm_task_steps);
    }
    if (pathname.endsWith("/fm_tasks")) {
      if (searchParams.get("status") === "in.(open,inbox)" && task.status === "done") return Response.json([]);
      if (init.method === "PATCH" && typeof init.body === "string") Object.assign(task, JSON.parse(init.body) as unknown);
      return Response.json(searchParams.get("select") === "id,planned_at" ? [] : [task]);
    }
    if (pathname.endsWith("/fm_task_kind_weights")) {
      if (init.method === "DELETE") {
        const index = weights.findIndex(w => searchParams.get("kind") === `eq.${w.kind}` && searchParams.get("phase_key") === `eq.${w.phase_key}`);
        if (index >= 0) weights.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      return Response.json(weights);
    }
    throw new Error("unexpected request");
  });
  return { task, step, db, weights };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("完了から見積もりの倍率を学習しない", () => {
  it.each(["task", "step"] as const)("%s の完了と再送で実績を集計せず、重みを読み書きしない", async target => {
    const { task, step, db, weights } = setup();
    const finish = () => target === "task"
      ? request("PATCH", `/v1/tasks/${task.id}`, { status: "done" }, { bindings: fakeScheduler().bindings })
      : request("PATCH", `/v1/steps/${step.id}`, { done: true });
    expect(await (await finish()).json()).toMatchObject({ status: "done" });
    expect(await (await finish()).json()).toMatchObject({ status: "done" });
    expect(db.mock.calls.map(([url]) => url.pathname).join(" ")).not.toMatch(/actuals|weights/u);
    expect(weights).toEqual([callWeight, existing]);
  });

  it("本人が設定した省略はそのまま残り、保存済み倍率は従来のプレビューだけに反映して削除できる", async () => {
    const { weights } = setup();
    const estimate = async () => (await request("POST", "/v1/tasks/estimate", { kind: "slides" })).json();
    const expected = () => estimateTask(taskKindSpec("slides"), null, weights.map(w => ({
      phaseKey: w.phase_key, multiplier: w.multiplier, skip: w.skip,
    }))).totalMinutes;
    const before = await estimate();
    expect(before).toMatchObject({ totalMinutes: expected() });
    expect((await request("DELETE", "/v1/task-weights/slides/@actuals")).status).toBe(204);
    expect(weights).toEqual([callWeight]);
    const after = await estimate();
    expect(after).toMatchObject({ totalMinutes: expected() });
    expect(after).not.toEqual(before);
  });
});
