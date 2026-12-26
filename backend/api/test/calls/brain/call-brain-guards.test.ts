import * as rhythm from "@felsmata/rhythm";
import { afterEach, assert, expect, it, vi } from "vitest";
import { checkedPlan, trialPlan } from "../../../src/calls/brain/call-brain-plan";
import { exampleCallDay } from "./call-brain-fixture";
import { modelText } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import { instant } from "../../planning/student-day";

afterEach(() => { vi.restoreAllMocks(); });

it("候補にあっても、まだ伝えていない案への合意を記録しない", async () => {
  const { turn, records, session, brain } = await liveCall(true);
  await turn();
  const open = records()[0];
  const candidate = session.plan?.candidates[0];
  assert(open && candidate?.effect);
  const saved = await brain.remember({ text: "分かった。", confirmed: candidate.id, metrics: open.metrics });
  expect(saved).toBe(false);
  expect(records()).toEqual([open]);
});

it("同じ文で変更先が異なる二つの案を聞いたとき、直後の肯定をどちらにも結び付けない", async () => {
  const { turn, records, brain } = await liveCall(true);
  const offer = await turn(human("15分後"));
  const first = records()[0];
  assert(first?.proposal?.effect);
  const taskId = crypto.randomUUID();
  const different = { ...first.proposal, id: crypto.randomUUID(), taskId, effect: { ...first.proposal.effect, taskId } };
  expect(await brain.remember({ ...first, proposal: different })).toBe(true);
  const state = await brain.begin([character(offer.text), human("うん")]);
  assert(state);
  expect(state.history.approved).toBeUndefined();
  expect(state.history.delivered).toEqual([]);
});

it("最初の返事から31秒後の合意も、先に伝えた案のIDで端末と終了時の確認に残す", async () => {
  const { turn, records, brain, session } = await liveCall(true);
  const clock = vi.spyOn(Date, "now").mockReturnValue(session.startedAt);
  const ask = await turn(human("15分後"));
  const candidate = records()[0]?.proposal;
  assert(candidate?.effect);
  clock.mockReturnValue(session.startedAt + 31_000);
  const result = await turn(character(ask.text), human("お願い"));
  const note = result.tools.find(tool => tool.function.name === "note_item");
  assert(note, "31秒後もnote_itemを送る");
  expect(JSON.parse(note.function.arguments)).toMatchObject({ candidateId: candidate.id });
  const transcript = "キャラクター: " + ask.text + "\n本人: お願い";
  expect(await brain.review(session.userId, session.callId, [candidate.id], transcript))
    .toMatchObject([{ candidateId: candidate.id, effect: candidate.effect }]);
});

it("検査に通る進行中の合意枠でも過ぎた開始を新しい候補として出さない", async () => {
  const { projection, node } = await exampleCallDay();
  const start = Date.parse(instant("09:00"));
  const engine = { ...projection.engine, now: Date.parse(instant("09:05")), agreed: [{ actionId: node.id, start, minutes: 20 }] };
  const schedule = rhythm.projectSchedule(engine);
  expect(schedule.decision.blocks[0]).toMatchObject({ actionId: node.id, agreed: true, start });
  const plan = checkedPlan({ engine, ...schedule });
  expect(plan.verified).toBe(true);
  expect(plan.candidates).toEqual([]);
});

it("不足なしという試算でも、独立の検査で枠の矛盾が見つかれば提案しない", async () => {
  const { projection, task } = await exampleCallDay();
  const plan = checkedPlan(projection);
  const trial = rhythm.tryChange(plan.engine, { kind: "decline", taskId: task.id, until: Date.parse(instant("09:15")) });
  expect(trial).toMatchObject({ resolves: true, shortageAfter: 0, violations: [] });
  const block = trial.decision.blocks[0];
  assert(block);
  block.end = Date.parse(instant("23:30"));
  expect(rhythm.verifyDecision(trial.input, trial)).not.toHaveLength(0);
  vi.spyOn(rhythm, "tryChange").mockReturnValueOnce(trial);
  expect(trialPlan(plan, "t1", "postpone", "15分後")).toEqual({ outcome: "unknown" });
});

it("上流の文章が複数の断片に分かれても4文目を読まない", async () => {
  const { turn } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("そっか。分か", "った。ありがとう。どこが", "気になる？"));
  const result = await turn(human("相談したい"));
  expect(result.text).toBe("そっか。分かった。ありがとう。");
});
