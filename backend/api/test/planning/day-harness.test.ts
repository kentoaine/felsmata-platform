import { afterEach, expect, it, vi } from "vitest";
import { runDayHarness, type HarnessStep } from "../../src/planning/day-harness";
import { prepareDay, projectDays } from "../../src/planning/day-projection";
import { studentDay } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

function fixture() {
  const input = studentDay("08:00", "usual");
  const prepared = prepareDay(input);
  const { decision } = projectDays(input, prepared);
  const first = decision.blocks[0];
  if (!first) throw new Error("missing test block");
  const invalid = { ...decision, blocks: [{ ...first, end: first.start }, ...decision.blocks.slice(1)] };
  return { engine: prepared.engine, decision, invalid };
}

it.each([undefined, "off", "draft"] as const)("設定 %s ではモデルも外部 API も呼ばない", mode => {
  const { engine, decision } = fixture();
  const model = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(runDayHarness(mode, engine, decision, model)).toBeUndefined();
  expect(model).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("違反を修正に渡し、解消した時点でレビューに進む。レビュー案も検算する", () => {
  const { engine, decision, invalid } = fixture();
  const model = vi.fn(({ stage }: HarnessStep) => stage === "fix" ? decision : invalid);
  const trace = runDayHarness("shadow", engine, decision, model);
  expect(model.mock.calls.map(([step]) => step.stage)).toEqual(["draft", "fix", "review"]);
  expect(model.mock.calls[1]?.[0].violations).toContainEqual(expect.objectContaining({ kind: "invalid_block" }));
  expect(model.mock.calls[2]?.[0].violations).toEqual([]);
  expect(trace).toEqual({ checks: [expect.any(Number), 0, expect.any(Number)], outcome: "rejected" });
  expect(trace?.checks.at(-1)).toBeGreaterThan(0);
});

it("修正が失敗し続けても2回で打ち切り、レビューを1回だけ検算する", () => {
  const { engine, decision, invalid } = fixture();
  const model = vi.fn((step: HarnessStep) => step.stage === "review" ? step.decision : invalid);
  const trace = runDayHarness("shadow", engine, decision, model);
  expect(model.mock.calls.map(([step]) => step.stage)).toEqual(["draft", "fix", "fix", "review"]);
  expect(trace?.checks).toHaveLength(4);
  expect(trace?.checks.every(count => count > 0)).toBe(true);
  expect(trace?.outcome).toBe("rejected");
});

it("初案が合格なら修正しない。モデルが枠を書き換えて例外を投げても原案とログを守る", () => {
  const { engine, decision } = fixture();
  const original = structuredClone(decision);
  const model = vi.fn(({ stage, decision: candidate }: HarnessStep) => {
    if (stage === "review") {
      candidate.blocks.length = 0;
      throw new Error("fixture failure");
    }
    return candidate;
  });
  expect(runDayHarness("shadow", engine, decision, model)).toEqual({ checks: [0], outcome: "error" });
  expect(decision).toEqual(original);
});

it("ローカルの仮案とレビューは外部送信せず、検算の回数と結果だけを返す", () => {
  const { engine, decision } = fixture();
  const original = structuredClone(decision);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const trace = runDayHarness("shadow", engine, decision);
  expect(trace?.outcome).toBe("verified");
  expect(trace?.checks.at(-1)).toBe(0);
  expect(decision).toEqual(original);
  expect(fetch).not.toHaveBeenCalled();
});
