import { estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskWithSteps } from "../src/models";
import { weightRow } from "../src/task-plan";
import { fakeScheduler } from "./fake-scheduler";
import { fakeDb, request } from "./group-request";

const now = "2026-12-15T09:00:00Z";
const callWeight = { kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call", updated_at: now };
const bodyOf = (init: RequestInit): unknown => typeof init.body === "string" ? JSON.parse(init.body) : null;

function setup(minutes: number[], failure?: "read" | "write") {
  const id = crypto.randomUUID();
  const step = { id: crypto.randomUUID(), task_id: id, minutes: 20, position: 0, title: "構成", done_at: null };
  const task: TaskWithSteps = {
    id, category_id: null, title: "資料", goal: "", due_at: null, load: "normal", source: "manual", status: "open",
    kind: "slides", created_at: now, completed_at: null, decompose_failed: false, fm_task_phases: [], fm_task_steps: [step],
  };
  const samples = minutes.map((actual, i) => ({
    task_id: i === 0 ? id : crypto.randomUUID(), estimated_minutes: 20,
    actual_minutes: actual, sessions: Math.ceil(actual / 25), completed_at: now,
  }));
  const weights = weightRow.array().parse([callWeight]);
  const reads: unknown[] = [];
  const writes: { conflict: string | null; body: unknown }[] = [];
  fakeDb().mockImplementation(({ pathname, searchParams }, init) => {
    if (pathname.endsWith("/rpc/fm_complete_task")) {
      task.status = "done";
      task.completed_at = now;
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/rpc/fm_set_step_done")) {
      const changed = { ...step, done_at: now };
      task.fm_task_steps[0] = changed;
      return Response.json([changed]);
    }
    if (pathname.endsWith("/fm_tasks")) {
      if (init.method === "PATCH") Object.assign(task, bodyOf(init));
      return Response.json(searchParams.get("select") === "planned_at" ? [] : [task]);
    }
    if (pathname.endsWith("/rpc/fm_task_actuals")) {
      reads.push(bodyOf(init));
      if (failure === "read") throw new TypeError("network unavailable");
      return Response.json(samples);
    }
    if (pathname.endsWith("/fm_task_kind_weights")) {
      if (init.method === "POST") {
        writes.push({ conflict: searchParams.get("on_conflict"), body: bodyOf(init) });
        if (failure === "write") return new Response(null, { status: 503 });
        const row = weightRow.parse(bodyOf(init));
        const index = weights.findIndex((w) => w.kind === row.kind && w.phase_key === row.phase_key);
        if (index < 0) weights.push(row);
        else weights[index] = row;
        return Response.json([row]);
      }
      if (init.method === "DELETE") {
        const index = weights.findIndex((w) =>
          searchParams.get("kind") === `eq.${w.kind}` && searchParams.get("phase_key") === `eq.${w.phase_key}`);
        if (index >= 0) weights.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      return Response.json(weights);
    }
    throw new Error("unexpected_request");
  });
  const finish = () => request("PATCH", `/v1/tasks/${id}`, { status: "done" }, fakeScheduler());
  const finishStep = () => request("PATCH", `/v1/steps/${step.id}`, { done: true });
  return { task, finish, finishStep, samples, weights, reads, writes };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("完了時の類型別の見積もり", () => {
  it.each([0, 1, 2])("完了タスクが%i件ならセッションの合計が多くても書かない", async (count) => {
    const state = setup(Array<number>(count).fill(100));
    expect((await state.finish()).status).toBe(200);
    expect(state.reads).toEqual([{ p_kind: "slides", p_limit: 200 }]);
    expect(state.writes).toEqual([]);
  });

  it("本人の進め方を残して比の中央値を使い、実績だけを削除すると次の見積もりが戻る", async () => {
    const state = setup([15, 30, 180]);
    const estimate = async () => (await request("POST", "/v1/tasks/estimate", { kind: "slides" })).json();
    const before = await estimate();
    expect(await (await state.finish()).json()).toMatchObject({ status: "done" });
    const saved = weightRow.parse(state.writes[0]?.body);
    expect(new Date(saved.updated_at).toISOString()).toBe(saved.updated_at);
    expect(state.writes).toEqual([{ conflict: "user_id,kind,phase_key", body: {
      kind: "slides", phase_key: "@actuals", source: "actuals", multiplier: 1.5, skip: false, updated_at: saved.updated_at,
    } }]);
    const expected = estimateTask(taskKindSpec("slides"), null, [
      { phaseKey: "material", multiplier: 1, skip: true }, { phaseKey: "@actuals", multiplier: 1.5, skip: false },
    ]);
    expect(await estimate()).toMatchObject({ totalMinutes: expected.totalMinutes });
    expect(await estimate()).not.toEqual(before);
    expect((await request("DELETE", "/v1/task-weights/slides/@actuals")).status).toBe(204);
    expect(state.weights).toEqual([callWeight]);
    expect(await estimate()).toEqual(before);
  });

  it.each([[1, 0.25], [120, 4]])("最後の一歩で完了したときも実績%i分の倍率を範囲内に収める", async (actual, expected) => {
    const state = setup([actual, actual, actual]);
    expect(await (await state.finishStep()).json()).toMatchObject({ status: "done" });
    expect(state.weights[1]?.multiplier).toBe(expected);
    await state.finishStep();
    expect(state.writes).toHaveLength(1);
  });

  it("途中の一歩や類型のないタスクの完了では集計しない", async () => {
    const state = setup([10, 20, 30]);
    state.task.fm_task_steps.push({ id: crypto.randomUUID(), task_id: state.task.id, title: "確認", minutes: 5, position: 1, done_at: null });
    expect(await (await state.finishStep()).json()).toMatchObject({ status: "open" });
    state.task.kind = null;
    expect((await state.finish()).status).toBe(200);
    expect(state.reads).toEqual([]);
  });

  it("今回のタスクに完走分がないとき、過去の実績から補正を復活させない", async () => {
    const state = setup([10, 20, 30, 40]);
    state.samples.shift();
    expect((await state.finish()).status).toBe(200);
    expect(state.writes).toEqual([]);
  });

  it.each([
    ["read", "fm_task_actuals", 0], ["write", "fm_task_kind_weights", 503],
  ] as const)("%s の失敗では上流の状態だけを記録し、完了を返す", async (failure, resource, status) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = setup([20, 30, 40], failure);
    const response = await state.finish();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "done" });
    expect(log.mock.calls).toEqual([["PostgREST", resource, status]]);
  });
});
