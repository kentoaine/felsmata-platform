import { verifyDecision, type DayDecision, type EngineInput, type Violation } from "@felsmata/rhythm";
import type { Env } from "../env";
import { MINUTE } from "./day-projection";

export type HarnessStep = {
  stage: "draft" | "fix" | "review";
  decision: DayDecision;
  violations: Violation[];
};

type Trace = { checks: number[]; outcome: "verified" | "rejected" | "error" };

// 外部送信しない固定シナリオ。最初の可動枠を5分遅らせ、違反時は元に戻す。
function fixtureModel(original: DayDecision) {
  return ({ stage, decision }: HarnessStep): DayDecision => {
    if (stage === "fix") return structuredClone(original);
    const block = decision.blocks.find(b => !b.agreed);
    if (block && stage === "draft") {
      block.start += 5 * MINUTE;
      block.end += 5 * MINUTE;
    }
    return decision;
  };
}

export function runDayHarness(
  mode: Env["DAY_HARNESS_MODE"], engine: EngineInput, original: DayDecision,
  model?: (step: HarnessStep) => DayDecision,
): Trace | undefined {
  if (mode !== "shadow") return;
  const checks: number[] = [];
  try {
    const propose = model ?? fixtureModel(original);
    let decision = structuredClone(original);
    let violations: Violation[] = [];
    function check(stage: HarnessStep["stage"]) {
      decision = propose({ stage, decision, violations });
      violations = verifyDecision(engine, decision);
      checks.push(violations.length);
    }
    check("draft");
    for (let i = 0; violations.length && i < 2; i++) check("fix");
    check("review");
    return { checks, outcome: violations.length ? "rejected" : "verified" };
  } catch {
    return { checks, outcome: "error" };
  }
}
