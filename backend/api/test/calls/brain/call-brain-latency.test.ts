import { afterEach, expect, it, vi } from "vitest";
import { ACKNOWLEDGE } from "../../../src/calls/brain/call-brain-speech";
import { delta, modelText, modelTool } from "./call-brain-sse";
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

it("すぐに返る三つの質問には前置きを付けない", async () => {
  const { turn } = await liveCall();
  const texts = ["どこが気になる？", "それはなんで？", "誰と話す？"];
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  for (const text of texts) {
    model.mockResolvedValueOnce(modelText(text));
    expect((await turn(human("相談"))).content).toEqual([text]);
  }
});

it("最初の文字を受け取れば文末が850msより後でも相づちを入れない", async () => {
  const { post, records } = await liveCall();
  simulatedTime();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const frame = (text: string) => encoder.encode("data: " + JSON.stringify(delta(text)) + "\n\n");
      controller.enqueue(frame("どこが"));
      setTimeout(() => {
        controller.enqueue(frame("気になる？"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }, 1000);
    },
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream));
  const answer = readAnswer(await post(human("相談")));
  await vi.advanceTimersByTimeAsync(1000);
  expect((await answer).content).toEqual(["どこが気になる？"]);
  expect(records()[0]?.metrics).toMatchObject({ firstTokenMs: 0, firstChunkMs: 1000 });
});

it("最初の文字が遅れるときだけ850msで一度、前と違う相づちを三種類以上使う", async () => {
  const { post, records } = await liveCall();
  simulatedTime();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const heard: string[] = [];
  for (const question of ["どこが気になる？", "それはなんで？", "誰と話す？", "どうしたい？"]) {
    model.mockImplementationOnce(after(900, modelText(question)));
    const answer = readAnswer(await post(human("相談")));
    await vi.advanceTimersByTimeAsync(900);
    const { content } = await answer;
    expect(content).toHaveLength(2);
    expect(content[1]).toBe(question);
    expect(content[0]).not.toBe(heard.at(-1));
    heard.push(content[0] ?? "");
    expect(records().at(-1)?.metrics).toMatchObject({ firstChunkMs: 850, firstTokenMs: 900 });
  }
  expect(new Set(heard).size).toBeGreaterThanOrEqual(3);
});

it("本人の終了時に最初の発話までの時間・差し替え総数・予備の有無だけを一度返す", async () => {
  const { bindings, post, turn, brain, session } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "alternate";
  simulatedTime();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"))
    .mockImplementationOnce(after(900, new Response(null, { status: 500 })))
    .mockResolvedValueOnce(modelText("30分だよ。"))
    .mockResolvedValueOnce(modelText("間に合うよ。代わりにやるね。"));
  const answer = readAnswer(await post(human("相談")));
  await vi.advanceTimersByTimeAsync(900);
  await answer;
  await turn(human("続き"));
  const { userId, callId } = session;
  expect(await brain.finish(crypto.randomUUID(), callId)).toBeUndefined();
  expect(await brain.finish(userId, callId)).toEqual({ firstChunkMs: 850, replaced: 3, usedFallback: true });
  expect(await brain.finish(userId, callId)).toBeUndefined();
});

it("遅れて終了した通話も集計でき、最初の音が無ければ0ミリ秒と区別する", async () => {
  const { brain, session } = await liveCall();
  vi.spyOn(Date, "now").mockReturnValue(session.expiresAt);
  await brain.alarm();
  expect(await brain.finish(session.userId, session.callId)).toEqual({ firstChunkMs: null, replaced: 0, usedFallback: false });
});

it("履歴の上限を超えて再起動しても、最初の音と差し替えと予備は通話全体を集計する", async () => {
  const { brain, records, restart, session, data } = await liveCall();
  const metrics = { cachedTokens: 0, tools: [], checkMs: 0, replaced: 1, codes: [] };
  await brain.remember({ text: "最初", metrics: { ...metrics, firstChunkMs: 850, usedFallback: true } });
  for (let i = 0; i < 129; i++) await brain.remember({ text: "続き", metrics: { ...metrics, firstChunkMs: 0 } });
  expect(records()).toHaveLength(128);
  expect(JSON.stringify(records())).not.toContain("最初");
  vi.spyOn(Date, "now").mockReturnValue(session.expiresAt);
  expect(await restart().finish(session.userId, session.callId)).toEqual({ firstChunkMs: 850, replaced: 130, usedFallback: true });
  expect(data.size).toBe(0);
});
