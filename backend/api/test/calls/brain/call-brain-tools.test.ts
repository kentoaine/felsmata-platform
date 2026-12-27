import { assert, expect, it, vi } from "vitest";
import { TOOLS, type CallContext } from "../../../src/mcp/agent-tools";
import { checkedPlan } from "../../../src/calls/brain/call-brain-plan";
import type { CallToolState } from "../../../src/calls/brain/call-brain-tools";
import { runTool } from "../../../src/mcp/tool-run";
import { exampleCallDay } from "./call-brain-fixture";
import { env } from "../scheduling/ring-support";

async function setup() {
  const { projection } = await exampleCallDay();
  const plan = checkedPlan(projection);
  const brain: CallToolState = { text: "明日", known: ["図は最後に選ぶ", "本文から書く"], plan };
  const ctx: CallContext = { surface: "call", maxEffect: "propose", userId: crypto.randomUUID(), env: await env("CALL", ""), brain };
  return { plan, brain, ctx };
}

it("道具は通話の3件だけを一覧順に出し、確認済みの記憶をその場で探す", async () => {
  const { ctx } = await setup();
  expect(Object.entries(TOOLS).filter(([, t]) => t.surfaces.includes("call")).map(([name]) => name))
    .toEqual(["recall", "try_plan", "propose"]);
  const network = vi.spyOn(globalThis, "fetch");
  try {
    expect(await runTool("recall", { query: "図" }, ctx)).toMatchObject({ kind: "ok", forModel: { approved: ["図は最後に選ぶ"] } });
    expect(await runTool("recall", { query: "座席" }, ctx)).toMatchObject({ kind: "ok", forModel: { approved: [] } });
    expect(await runTool("recall", { query: "図" }, { ...ctx, brain: undefined })).toMatchObject({ kind: "blocked" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

it("試算は本人が指定した日時だけを読み、モデルが渡した日時や別の候補を使わない", async () => {
  const { ctx, plan, brain } = await setup();
  const candidate = plan.candidates[0];
  assert(candidate);
  const request = { task: "t1", kind: "postpone" };
  expect(await runTool("try_plan", { ...request, until: 0 }, ctx)).toMatchObject({ kind: "respond_to_model" });
  expect(brain.trial).toBeUndefined();
  expect(await runTool("try_plan", request, ctx)).toMatchObject({ kind: "ok", forModel: { outcome: "short" } });
  expect(brain.trial).toMatchObject({ outcome: "short", candidate });
  expect(await runTool("propose", { candidateId: crypto.randomUUID() }, ctx))
    .toMatchObject({ kind: "ok", forModel: { code: "unknown_candidate" } });
  const select = { candidateId: candidate.id };
  expect(await runTool("propose", select, { ...ctx, maxEffect: "read" })).toMatchObject({ kind: "blocked" });
  expect(brain.selection).toBeUndefined();
  expect(await runTool("propose", select, ctx)).toMatchObject({ kind: "ok", forModel: select });
  expect(brain.selection).toEqual(candidate);
});
