import { afterEach, assert, expect, it, vi } from "vitest";
import { MINUTE } from "../../../src/planning/day-projection";
import { modelTool } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import { instant } from "../../planning/student-day";

afterEach(() => { vi.restoreAllMocks(); });

it("9時から14分たって選んだ開始案を作り直し、同じ時刻を確認に送る", async () => {
  const { session, turn, records } = await liveCall();
  const original = session.plan?.candidates[0];
  assert(original);
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 14 * MINUTE);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model")).mockResolvedValueOnce(modelTool("propose", { candidateId: original.id }));
  const ask = await turn(human("案を聞きたい"));
  expect(ask.text).toContain("今日9時15分から");
  expect(records()[0]?.proposal?.effect).toMatchObject({ startAt: new Date(instant("09:15")).toISOString() });
  const reply = await turn(character(ask.text), human("はい"));
  expect(reply.tools[0]?.function.arguments).toContain("2026-12-07 09:15");
});

it.each([[10, "9時25分"], [14, "9時30分"]] as const)("9時%d分に言った15分後はその時点から計算し、計画の次の枠を使う", async (elapsed, time) => {
  const { session, turn } = await liveCall();
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + elapsed * MINUTE);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const answer = await turn(human("原稿を15分後に延期して"));
  expect(answer.text).toContain("今日" + time + "から");
  expect(answer.text).not.toContain("9時15分");
});

it("再起動で作り直せない開始案は今からと伝え、締切の見通しや過ぎた開始を使わない", async () => {
  const { session, brain, restart, turn, records } = await liveCall();
  const candidate = session.plan?.candidates[0];
  assert(candidate);
  const restarted = restart();
  vi.spyOn(brain, "use").mockImplementation((...args) => restarted.use(...args));
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 14 * MINUTE);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model")).mockResolvedValueOnce(modelTool("propose", { candidateId: candidate.id }));
  const answer = await turn(human("案を聞きたい"));
  expect(answer.text).toContain("今から");
  expect(answer.text).not.toMatch(/9時|締切|間に合う|この案でいい/u);
  expect(records()[0]?.proposal?.effect).toBeUndefined();
});

it("先送りが間に合わないときに返す代案も現在の枠で作る", async () => {
  const { session, turn, records } = await liveCall();
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 14 * MINUTE);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const answer = await turn(human("原稿を明日に回したい"));
  expect(answer.text).toContain("足りない");
  expect(answer.text).toContain("今日9時15分から");
  expect(records()[0]?.proposal?.effect).toMatchObject({ startAt: new Date(instant("09:15")).toISOString() });
});

it("読み上げた後で過ぎた時刻は肯定されても端末の候補にしない", async () => {
  const { session, turn, records } = await liveCall();
  const candidate = session.plan?.candidates[0];
  assert(candidate);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model")).mockResolvedValueOnce(modelTool("propose", { candidateId: candidate.id }));
  const ask = await turn(human("案を聞きたい"));
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 14 * MINUTE);
  const reply = await turn(character(ask.text), human("はい"));
  expect(reply.tools).toEqual([]);
  expect(reply.text).toContain("過ぎ");
  expect(records()[1]?.confirmed).toBeUndefined();
});
