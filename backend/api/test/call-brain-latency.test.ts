import { afterEach, expect, it, vi } from "vitest";
import { ACKNOWLEDGE } from "../src/call-brain-speech";
import { modelText, modelTool } from "./call-brain-sse";
import { human, liveCall, readAnswer } from "./call-brain-worker";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function simulatedTime() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => { controller.abort(); }, ms);
    return controller.signal;
  });
}

function after(ms: number, response: Response) {
  return (_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => { resolve(response); }, ms);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    }, { once: true });
  });
}

it("900ms後の障害では相づちだけなので予備に切り替える", async () => {
  const { bindings, post, records } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "alternate";
  simulatedTime();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"))
    .mockImplementationOnce(after(900, new Response(null, { status: 500 })))
    .mockResolvedValueOnce(modelText("どこが気になる？"));
  const answer = readAnswer(await post(human("相談")));
  await vi.advanceTimersByTimeAsync(900);
  expect((await answer).content).toEqual([ACKNOWLEDGE, "どこが気になる？"]);
  expect(model).toHaveBeenCalledTimes(2);
  expect(records()[0]?.metrics).toMatchObject({ usedFallback: true });
});

it("一文字も返らなかった場合も予備を一度だけ試す", async () => {
  const { bindings, turn } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "alternate";
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"))
    .mockResolvedValueOnce(modelText("")).mockResolvedValueOnce(modelText("どこが気になる？"));
  expect((await turn(human("相談"))).text).toContain("どこが気になる？");
  expect(model).toHaveBeenCalledTimes(2);
});

it("2.5秒ずつの3段と予備を含めた返事全体が6秒で止まる", async () => {
  const { bindings, post, records } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "alternate";
  simulatedTime();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"))
    .mockImplementationOnce(after(2500, modelTool("recall", { query: "原稿" })))
    .mockImplementationOnce(after(2500, modelTool("recall", { query: "図" })))
    .mockImplementationOnce(after(2500, modelText("どこが気になる？")));
  const started = Date.now();
  const answer = readAnswer(await post(human("相談"))).then(reply => ({ ...reply, elapsed: Date.now() - started }));
  await vi.advanceTimersByTimeAsync(7500);
  const completed = await answer;
  expect(completed.elapsed).toBe(6000);
  expect(completed.content).toEqual([ACKNOWLEDGE, "ごめん、もう一回言ってくれる？"]);
  expect(model).toHaveBeenCalledTimes(3);
  expect(records()[0]?.metrics.codes).toContain("timeout");
});

it("最後の道具の待ち時間も返事全体の残り時間までにする", async () => {
  const { post, brain } = await liveCall();
  simulatedTime();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"))
    .mockImplementationOnce(after(5900, modelTool("recall", { query: "原稿" })));
  vi.spyOn(brain, "use").mockImplementation(() => new Promise(() => undefined));
  const started = Date.now();
  const elapsed = readAnswer(await post(human("相談"))).then(() => Date.now() - started);
  await vi.advanceTimersByTimeAsync(6500);
  expect(await elapsed).toBe(6000);
});

it("記録の保存を待ってストリームを6秒より長く開いたままにしない", async () => {
  const { post, brain } = await liveCall();
  simulatedTime();
  vi.spyOn(globalThis, "fetch").mockImplementation(after(5800, modelText("どこが気になる？")));
  vi.spyOn(brain, "remember").mockImplementation(() => new Promise(() => undefined));
  const started = Date.now();
  const elapsed = readAnswer(await post(human("相談"))).then(() => Date.now() - started);
  await vi.advanceTimersByTimeAsync(7000);
  expect(await elapsed).toBe(6000);
});
