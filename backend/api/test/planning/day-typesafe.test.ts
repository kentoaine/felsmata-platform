import { verifyDecision } from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { prepareDay, projectDays } from "../../src/planning/day-projection";
import { checkDayProbabilities } from "../../src/planning/day-typesafe";
import { titleSimilarity } from "../../src/tasks/decomposition-context";
import { instant, studentDay } from "./student-day";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const env = { DAY_TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "mock" };
const model = "jev-1.13.0";
const answer = (yes: number) => ({
  type: "choice", choice: yes >= 0.5 ? "yes" : "no", probabilities: { yes, no: 1 - yes }, confidence: Math.abs(2 * yes - 1),
});

function fixture() {
  const input = structuredClone(studentDay("08:00", "usual"));
  input.profile.ai_consent_version = "ai-v3";
  input.profile.ai_consent_at = instant("07:00");
  const titles = ["論文を送付", "レポート提出"] as const;
  expect(titleSimilarity(...titles)).toBe(0);
  input.tasks = input.tasks.slice(0, 2).map((task, i) => ({
    ...task, title: titles[i] ?? "", due_at: instant("22:00"), planned_at: i ? instant("12:30") : null,
    fm_task_steps: task.fm_task_steps.slice(0, 1),
  }));
  const prepared = prepareDay(input);
  const { decision } = projectDays(input, prepared);
  return { input, engine: prepared.engine, decision };
}

it.each([[0.05, "candidate"], [0.65, "candidate"], [0.899, "candidate"], [0.9, "confirm"], [1, "confirm"]] as const)(
  "Dice が0でも工程・締切から拾い、確率 %s で %s まで。合意した開始や別件を消さない", async (yes, gate) => {
    const { input, engine, decision } = fixture();
    const before = structuredClone({ input, engine, decision });
    const fetch = vi.fn().mockResolvedValue(Response.json({ model, answers: { sameWork: answer(yes) } }));
    vi.stubGlobal("fetch", fetch);
    expect(await checkDayProbabilities(env, input, engine, decision)).toEqual({ calls: 1, sameWork: yes, gate });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(decision.blocks.some(b => b.agreed && b.start === Date.parse(instant("12:30")))).toBe(true);
    expect(new Set(decision.blocks.map(b => b.taskId)).size).toBe(2);
    expect({ input, engine, decision }).toEqual(before);
    expect(verifyDecision(engine, decision)).toEqual([]);
  },
);

it("余裕のない日と既存の確認候補だけを一括で判定し、件数・区分以外を送らない", async () => {
  const { input, engine, decision } = fixture();
  decision.conflicts.push({ actionId: "private", start: engine.now });
  const answers = { sameWork: answer(0.55), dayMode: answer(0.95), intervene: answer(0.04) };
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
    const body = z.strictObject({ model: z.string(), state: z.unknown(), questions: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(z.string().parse(init.body)));
    bodies.push({ ...body, questions: Object.keys(body.questions).sort() });
    return Response.json({ model, answers, usage: {} });
  });
  expect(await checkDayProbabilities(env, input, engine, decision, true)).toEqual({
    calls: 1, sameWork: 0.55, gate: "candidate", dayMode: 0.95, intervene: 0.04,
  });
  expect(bodies).toEqual([{
    model, questions: ["dayMode", "intervene", "sameWork"],
    state: { tasks: 2, focusBlocks: 2, tightDeadlines: 0, startConflicts: 1,
      pair: { actions: [1, 1], commonActions: 0, deadlines: "same", agreedStarts: 1 } },
  }]);
});

it("鍵・同意・対象がなければ送信しない", async () => {
  const { input, engine, decision } = fixture();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await checkDayProbabilities({ ...env, TYPESAFE_API_KEY: "" }, input, engine, decision)).toBeUndefined();
  expect(await checkDayProbabilities({ ...env, DAY_TYPESAFE_ENABLED: "false" }, input, engine, decision)).toBeUndefined();
  expect(await checkDayProbabilities(env, input, engine, { ...decision, blocks: [] })).toEqual({ calls: 0 });
  input.profile.ai_consent_at = null;
  expect(await checkDayProbabilities(env, input, engine, decision)).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("応答の不整合・HTTP エラー・タイムアウトは確率を使わず候補を残す", async () => {
  const { input, engine, decision } = fixture();
  const sameWork = answer(0.98);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const body of [
    { model: "other", answers: { sameWork } }, { model, answers: { sameWork, extra: sameWork } },
    { model, answers: { sameWork: { ...sameWork, confidence: 0.1 } } },
    { model, answers: { sameWork: { ...sameWork, probabilities: { yes: 0.98, no: 0.5 } } } },
    { model, answers: { sameWork: { ...sameWork, text: "unexpected" } } },
  ]) fetch.mockResolvedValueOnce(Response.json(body));
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 })).mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(() => new Promise(() => {}));
  for (let i = 0; i < 8; i++) {
    expect(await checkDayProbabilities(env, input, engine, decision)).toEqual({ calls: 1, gate: "candidate" });
  }
  expect(verifyDecision(engine, decision)).toEqual([]);
});
