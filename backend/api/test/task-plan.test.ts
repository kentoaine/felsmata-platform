import { TASK_KINDS, estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { now, setup } from "./task-tree-api";

const weightRows = [{
  kind: "slides", phase_key: "*", multiplier: 1.5, skip: false, source: "call", updated_at: now,
}];

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("POST /tasks/estimate", () => {
  it("ブッチングのプレビューには本人の重みを反映し、タスクも木も保存しない", async () => {
    const { post, rows, rpcBodies, model } = setup({ weights: weightRows });
    const shown = await (await post("/tasks/estimate", { kind: "slides", quantity: 20 })).json<{ totalMinutes: number; phases: object[] }>();
    const expected = estimateTask(taskKindSpec("slides"), 20, [{ phaseKey: "*", multiplier: 1.5, skip: false }]);
    expect(shown.totalMinutes).toBe(expected.totalMinutes);
    expect(rows).toEqual([]);
    expect(rpcBodies).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(shown).toMatchObject({ kind: "slides", quantity: 20, capped: false });
    expect(shown.phases[0]).toEqual({ key: expect.any(String) as string, name: expect.any(String) as string, minutes: expect.any(Number) as number, skipped: false });
  });

  it("量が無ければ既定の量、auto と上限超過は断り、何も保存しない", async () => {
    const { post, rows } = setup();
    const response = await post("/tasks/estimate", { kind: "report" });
    expect(await response.json()).toMatchObject({ quantity: taskKindSpec("report").defaultQuantity });
    expect((await post("/tasks/estimate", { kind: "auto" })).status).toBe(400);
    expect((await post("/tasks/estimate", { kind: "slides", quantity: 101 })).status).toBe(422);
    expect(rows).toHaveLength(0);
  });
});

describe("GET /task-kinds と /task-weights", () => {
  it("15類型の工程と出典を返し、分解用の行動の手本は含めない", async () => {
    const { send } = setup();
    const { kinds } = await (await send("/task-kinds", "GET")).json<{ kinds: { kind: string; phases: object[]; sources: object[] }[] }>();
    expect(kinds.map((kind) => kind.kind)).toEqual([...TASK_KINDS]);
    for (const [index, kind] of TASK_KINDS.entries()) {
      const { phases, sources } = taskKindSpec(kind);
      expect(kinds[index]?.phases).toEqual(phases.map(({ key, name, todo, skippable }) => ({ key, name, todo, skippable })));
      expect(kinds[index]?.sources).toEqual(sources);
    }
  });

  it("重みを camelCase で返し、基準に戻す操作は行が無くても204", async () => {
    const { send, db } = setup({ weights: weightRows });
    expect(await (await send("/task-weights", "GET")).json()).toEqual({
      weights: [{ kind: "slides", phaseKey: "*", multiplier: 1.5, skip: false, source: "call", updatedAt: now }],
    });
    const remove = vi.spyOn(db, "remove").mockResolvedValue();
    expect((await send("/task-weights/slides/*", "DELETE")).status).toBe(204);
    expect(remove).toHaveBeenCalledWith("fm_task_kind_weights", "kind=eq.slides&phase_key=eq.*");
    expect((await send("/task-weights/slides/%40actuals", "DELETE")).status).toBe(204);
    expect(remove).toHaveBeenLastCalledWith("fm_task_kind_weights", "kind=eq.slides&phase_key=eq.%40actuals");
    expect((await send("/task-weights/slides/Bad", "DELETE")).status).toBe(400);
  });
});
