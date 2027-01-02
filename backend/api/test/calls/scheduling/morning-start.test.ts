import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ladderInput, placeNudges, type LadderPlan } from "../../../src/calls/scheduling/call-rules";

// iOS の ApprovedMorningPlanTests が確定前後の CallLadder.Plan と照合する送信例。
it("今日必須の10:30の枠は、個別の約束がなくても確定前後とも10:45に1件だけ声をかける", () => {
  const data: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "morning-start.json"), "utf8"));
  const plan = ladderInput.shape.plan.unwrap().parse(data);
  const at = (time: string) => Date.parse(`2026-01-01T${time}:00+09:00`);
  function times(input: LadderPlan, agreements: number[] = []) {
    const rules = { timeZone: "Asia/Tokyo", busy: [], ladder: { intensity: "normal" as const, plan: input } };
    return placeNudges(rules, agreements, [], at("09:00")).map(call => call.at);
  }
  expect(times(plan)).toEqual([at("10:45")]);
  const separate = { ...plan, blocks: plan.blocks.map(block => ({ ...block, agreed: true })) };
  expect(times(separate)).toEqual([]);
  expect(times(separate, [at("10:30")])).toEqual([at("10:45")]);
  expect(times({ ...plan, blocks: [] })).toEqual([]);
});
