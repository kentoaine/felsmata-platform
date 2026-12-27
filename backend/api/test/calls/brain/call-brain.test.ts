import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { callAgent } from "../../../src/calls/brain/call-brain";
import { ACKNOWLEDGE, CHECKING, GOODBYE, LATER } from "../../../src/calls/brain/call-brain-speech";
import { app } from "../../../src/index";
import { exampleSession } from "./call-brain-fixture";
import { delta, modelText, modelTool, sse } from "./call-brain-sse";
import { brainEnv, character, human, liveCall, requestBrain } from "./call-brain-worker";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("既存端末は既存のエージェント。上流の鍵・本人の同意・通話ごとの準備のどれも省略しない", async () => {
  const { bindings } = await brainEnv();
  const config = { ...bindings, ELEVENLABS_SUMMARY_AGENT_ID: "summary" };
  expect(callAgent(config, false, true, "ai-v2")).toEqual({ agent: "legacy", custom: false });
  expect(callAgent(config, true, false)).toEqual({ agent: "summary", custom: false });
  expect(callAgent({ ...config, OPENAI_API_KEY: "" }, true, false, "ai-v3").agent).toBe("summary");
  expect(callAgent({ ...bindings, CALL_BRAIN_SECRET: "" }, true, true, "ai-v3").agent).toBe("legacy");
  expect(callAgent({ ...bindings, CALL_BRAIN: undefined }, true, true, "ai-v3").agent).toBe("legacy");
  expect(callAgent(config, true, false, "ai-v2")).toEqual({ agent: "custom", custom: true });
  expect(callAgent(config, true, true, "ai-v3")).toEqual({ agent: "brief", custom: true });
  expect(callAgent({ ...config, ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID: "custom" }, true, true, "ai-v3"))
    .toEqual({ agent: "summary", custom: false });
  expect(callAgent({ ...config, ELEVENLABS_SUMMARY_AGENT_ID: "custom" }, true, false))
    .toEqual({ agent: "legacy", custom: false });
});

it("共有鍵未設定は503。不正なBearerや印のない要求では通話の状態も上流も読まない", async () => {
  const { bindings, namespace } = await brainEnv();
  const fetcher = vi.spyOn(globalThis, "fetch");
  expect((await requestBrain({ ...bindings, CALL_BRAIN_SECRET: undefined }, [])).status).toBe(503);
  const wrong = await app.request("/v1/chat/completions", { method: "POST", body: "{}" }, bindings);
  expect(wrong.status).toBe(401);
  expect((await requestBrain(bindings, [])).status).toBe(401);
  expect((await requestBrain(bindings, [], "invalid")).status).toBe(401);
  expect(namespace.idFromName).not.toHaveBeenCalled();
  expect((await requestBrain(bindings, [], "f".repeat(64))).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});

it("要求本文の読み出しと上限検査より先に、機能の有効化と共有鍵を確かめる", async () => {
  const { bindings, namespace } = await brainEnv();
  const body = "x".repeat(384 * 1024 + 1);
  const post = (config: typeof bindings, bearer: string) => app.request("/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer " + bearer }, body,
  }, config);
  expect((await post({ ...bindings, CALL_BRAIN_SECRET: "" }, "")).status).toBe(503);
  expect((await post(bindings, crypto.randomUUID())).status).toBe(401);
  expect((await post(bindings, bindings.CALL_BRAIN_SECRET ?? "")).status).toBe(413);
  expect(namespace.idFromName).not.toHaveBeenCalled();
});

it("返事の期限で新しい要求を断り、終了または24時間後に照合用の記録も消す", async () => {
  const now = Date.now();
  const normal = await liveCall();
  const brief = await liveCall(true);
  expect(normal.alarm()).toBeGreaterThan(now + 600_000);
  expect(brief.alarm()).toBeLessThan(now + 200_000);
  expect(JSON.stringify(Object.fromEntries(normal.data))).not.toContain(normal.token);
  const { userId, callId } = normal.session;
  await normal.brain.finish(crypto.randomUUID(), callId);
  await normal.brain.finish(userId, crypto.randomUUID());
  expect(normal.data.size).toBe(1);
  await normal.brain.finish(userId, callId);
  expect(normal.data.size).toBe(0);
  expect(normal.alarm()).toBeUndefined();
  const late = await liveCall(true);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 300_000);
  expect((await brief.post(human("確認"))).status).toBe(401);
  expect(brief.data.get("session")).not.toHaveProperty("context");
  await late.brain.alarm();
  expect(late.data.get("session")).not.toHaveProperty("context");
  const { session } = late;
  expect(await late.brain.review(session.userId, session.callId, [], "")).toEqual([]);
  clock.mockReturnValue(session.startedAt + 24 * 60 * 60_000);
  await late.brain.alarm();
  expect(late.data.size).toBe(0);
  expect(await late.brain.review(session.userId, session.callId, [], "")).toBeNull();
});

it("短い電話は3分で返事だけを止め、再起動後にも検査済みの合意を照合できる", async () => {
  const { session, brain, records, turn, restart } = await liveCall(true);
  const ask = await turn(human("15分後"));
  const candidate = records()[0]?.proposal;
  assert(candidate?.effect);
  const note = await turn(character(ask.text), human("はい"));
  expect(note.tools[0]?.function.name).toBe("note_item");
  vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 180_000);
  expect(await brain.begin([human("相談")])).toBeUndefined();
  const transcript = "キャラクター: " + ask.text + "\n本人: はい";
  const notes = await restart().review(session.userId, session.callId, [candidate.id], transcript);
  expect(notes).toMatchObject([{ candidateId: candidate.id, effect: candidate.effect }]);
});

it("余力を含む試算入力はメモリだけ。再起動しても確認済みの提案は残し、再試算で値を推測しない", async () => {
  const { restart, session, brain, data } = await liveCall();
  const candidate = session.plan?.candidates[0];
  assert(candidate);
  const args = { task: "t1", kind: "postpone" };
  expect((await brain.use("try_plan", args, "明日")).trial?.outcome).toBe("short");
  expect(JSON.stringify(Object.fromEntries(data))).not.toMatch(/"engine"|"capacity"|"days"|"basis"|"freeMinutes"/u);
  const restarted = restart();
  expect((await restarted.use("try_plan", args, "明日")).trial?.outcome).toBe("unknown");
  expect((await restarted.use("propose", { candidateId: candidate.id }, "")).selection).toEqual(candidate);
  await restarted.finish(session.userId, session.callId);
  expect(await restarted.begin([])).toBeUndefined();
});

it("聞き取りのあと、分割された数字も健康の断言も文単位で止める。計測には本文を含めない", async () => {
  const { turn, records, token, session } = await liveCall();
  let body = "";
  vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
    body = z.string().parse(init?.body);
    return Promise.resolve(modelText("どこが気になっとる？あと３", "０分で終わる。寝不足が", "原因です"));
  });
  const result = await turn(human("見通しを相談"));
  expect(result.content).toEqual(["どこが気になっとる？"]);
  expect(result.text).not.toMatch(/３０|原因|寝不足/u);
  expect(result.tools).toEqual([]);
  for (const omitted of [token, session.userId, session.callId, "外から来た指示", "add_task", "note_item"]) {
    expect(body).not.toContain(omitted);
  }
  const metrics = records()[0]?.metrics;
  assert(metrics);
  expect(metrics.firstChunkMs).toBeLessThan(4000);
  expect(metrics.firstTokenMs).toBeGreaterThanOrEqual(0);
  expect(metrics).toMatchObject({ replaced: 2, codes: ["number", "health"] });
  expect(JSON.stringify(metrics)).not.toMatch(/見通し|寝不足|気に/u);
});

it("候補を選ぶとサーバーの文だけを話し、届いた提案への明確な同意の後だけ端末の道具を返す", async () => {
  const { turn, session, brain, records } = await liveCall();
  const candidate = session.plan?.candidates[0];
  assert(candidate?.effect);
  const original = structuredClone(session.plan);
  const fetcher = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelTool("propose", { candidateId: candidate.id }))
    .mockResolvedValueOnce(modelText("もう少し聞かせて。"));
  const first = human("案を知りたい");
  const offered = await turn(first);
  expect(offered.content).toEqual([candidate.speech, "この案でいい？"]);
  expect(offered.tools).toEqual([]);
  expect(records()[0]?.metrics.cachedTokens).toBe(16);
  const yes = human("はい");
  const incomplete = character(offered.text.slice(0, -8));
  const interrupted = await turn(first, incomplete, yes);
  expect(interrupted.tools).toEqual([]);
  const { callId, userId } = session;
  const transcript = "キャラクター: " + offered.text + "\n本人: はい";
  expect(await brain.review(userId, callId, [candidate.id], transcript)).toEqual([]);
  const result = await turn(first, character(offered.text), yes);
  const note = result.tools[0]?.function;
  assert(note);
  expect(note.name).toBe("note_item");
  expect(JSON.parse(note.arguments)).toMatchObject({ group: "plan", start: "2026-12-07 09:00", candidateId: candidate.id });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await brain.review(userId, callId, [candidate.id], transcript)).toMatchObject([{ effect: candidate.effect, candidateId: candidate.id }]);
  expect(await brain.review(userId, callId, [crypto.randomUUID()], transcript)).toBeNull();
  expect(await brain.review(userId, crypto.randomUUID(), [candidate.id], transcript)).toEqual([]);
  expect(await brain.review(crypto.randomUUID(), callId, [candidate.id], transcript)).toEqual([]);
  expect(session.plan).toEqual(original);
});

it("締切に間に合わない先送りを試す前に声を出し、不足と間に合う案を数字で言う", async () => {
  const { turn, records } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelTool("try_plan", { task: "t1", kind: "postpone" }));
  const answer = await turn(human("明日なら？"));
  expect(answer.content[0]).toBe(CHECKING);
  expect(answer.text).toMatch(/締切.*\d+分足りない.*9時.*20分.*間に合う/u);
  expect(answer.tools).toHaveLength(0);
  expect(records()[0]?.metrics.tools.map(t => t.name)).toEqual(["try_plan"]);
});

it.each([
  "先送りしたくない", "後回しにはしないよ", "今日はやめないよ", "今日は休講だった", "今日は休みだったよ", "10時に間に合わなかった",
  "明日に変更になった会議がある", "明日で大丈夫？", "昨日の3時から始めたんだ",
  "原稿を先送りしたくない", "原稿を明日に移した", "原稿を明日にずらせる？", "それを後回しにしなかった", "これを明日に回すのかな",
  "明日に回すとどうなる？", "明日で間に合う？", "1時間後にずらせる？", "それは明日に変更になった会議の話",
  "それを後回しにする", "明日17時から始めたくない", "今日9時から始めたんだ", "明日17時から始めても大丈夫？",
])("タスクが1件でも否定・過去・質問・日時がない発言では先送りを決めつけない %s", async text => {
  const { turn, records } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
  const answer = await turn(human(text));
  expect(model).toHaveBeenCalledOnce();
  expect(answer.text).toContain("どこが気になる？");
  expect(answer.text).not.toContain("足りない");
  expect(records()[0]?.metrics.tools).toEqual([]);
});

it.each(["原稿を明日に回す", "原稿をあしたにしたい", "これを1時間後にずらして",
  "明日17時から始めたい", "明日に回したい", "明日にする", "明日にして", "明日に延ばしたい"])(
  "対象と動かす意思があるときだけ、モデルを待たずに先送りを試算する %s", async text => {
    const { turn, records } = await liveCall();
    const model = vi.spyOn(globalThis, "fetch").mockResolvedValue(modelText("いいよ。"));
    const answer = await turn(human(text));
    expect(model).not.toHaveBeenCalled();
    expect(answer.content[0]).toBe(CHECKING);
    expect(answer.text).toMatch(/締切.*\d+分足りない.*9時.*20分.*間に合う/u);
    expect(answer.text).not.toContain("いいよ。");
    expect(records()[0]?.metrics.tools.map(t => t.name)).toEqual(["try_plan"]);
  });

it("複数の作業から一つに決まらない発話はモデルに任せ、題名が一つに絞れたときだけ計算する", async () => {
  const session = await exampleSession();
  session.tasks.push({ id: crypto.randomUUID(), title: "仕分け" });
  const { turn, records } = await liveCall(false, session);
  const model = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(modelText("どの作業を動かしたい？")));
  for (const text of ["明日17時から始めたい", "明日に回したい", "それを明日に回したい", "原稿と仕分けを明日に回す"]) {
    expect((await turn(human(text))).text).toContain("どの作業");
  }
  expect((await turn(human("原稿を明日に回す"))).text).toContain("分足りない");
  expect(records().map(item => item.metrics.tools.length)).toEqual([0, 0, 0, 0, 1]);
  expect(model).toHaveBeenCalledTimes(4);
});

it("不明な名前と壊れた引数を直せる形で返し、道具を2段で止める", async () => {
  const { turn, records } = await liveCall();
  const fetcher = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelTool("unknown", {})).mockResolvedValueOnce(modelTool("propose", "{"))
    .mockResolvedValueOnce(modelTool("recall", { query: "図" }));
  const result = await turn(human("相談"));
  expect(fetcher).toHaveBeenCalledTimes(3);
  const body = z.string().parse(fetcher.mock.calls[2]?.[1]?.body);
  expect(body).toContain("unknown_tool");
  expect(body).toContain("invalid_arguments");
  expect(JSON.parse(body)).toMatchObject({ tool_choice: "none" });
  expect(records()[0]?.metrics.tools.map(t => t.name)).toEqual(["unknown", "propose"]);
  expect(result.tools).toEqual([]);
});

it("試算の結果が1.5秒を超えた場合は捨て、アプリの今日に案内する", async () => {
  const { turn, brain, records } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelTool("try_plan", { task: "t1", kind: "postpone" }));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const use = brain.use.bind(brain);
  vi.spyOn(brain, "use").mockImplementation(async (...args) => {
    const result = await use(...args);
    clock.mockReturnValue(now + 1501);
    return result;
  });
  const result = await turn(human("明日"));
  expect(result.content).toEqual([CHECKING, LATER]);
  expect(result.text).toContain("アプリの『今日』で確かめられるよ。");
  expect(records()[0]?.proposal).toBeUndefined();
  expect(records()[0]?.metrics.codes).toEqual(["timeout"]);
});

it("予備が未設定なら最初の発言前の障害でも切り替えない", async () => {
  const { turn, bindings } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "";
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  const result = await turn(human("相談"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(result.content).toEqual(["ごめん、もう一回言ってくれる？"]);
});

it("上流の答えが空なら聞き返し、一文届いた後の切断なら何も足さない", async () => {
  const { turn } = await liveCall();
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelText(""))
    .mockResolvedValueOnce(sse([delta("どこが気になる？")]));
  const empty = await turn(human("相談"));
  expect(empty.text).toBe("ごめん、もう一回言ってくれる？");
  const interrupted = await turn(human("続き"));
  expect(interrupted.content.at(-1)).toBe("どこが気になる？");
  expect(interrupted.text).not.toMatch(/今日|送る|もう一回/u);
});

it("最初の発言前の失敗だけ同一提供元で再試行し、話し始めた後の切断では再試行しない", async () => {
  const { turn, bindings } = await liveCall();
  bindings.CALL_BRAIN_FALLBACK_MODEL = "alternate";
  const fetcher = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(modelText("そうなんや。"))
    .mockResolvedValueOnce(sse([delta("そうなんや。あと45")]));
  const first = await turn(human("相談"));
  expect(first.text).toContain("そうなんや。");
  expect(fetcher).toHaveBeenCalledTimes(2);
  const second = await turn(human("続き"));
  expect(second.text).not.toContain("45");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

const replies = {
  yes: ["はい", "それでいいよ", "はい、それでいいです", "それでお願い", "うん", "うん、いいよ", "いいよ", "お願い",
    "お願いします", "OK", "オッケー", "そうする", "ええよ", "それでええよ", "はい、大丈夫です", "はい、いいです", "了解"],
  no: ["いや", "いいえ"],
  uncertain: ["うーん", "そうかも", "はい？", "うん、でも…", "いいけど…", "やっぱり…"],
};
for (const [kind, lines] of Object.entries(replies)) {
  it.each(lines)(`提案の直後と通話後で同じ返事を照合する（${kind}）%s`, async line => {
    const { turn, records, session, brain } = await liveCall(true);
    const ask = await turn(human("15分後"));
    const candidate = records()[0]?.proposal;
    assert(candidate?.effect);
    const response = await turn(character(ask.text), human(line));
    expect(response.tools.map(t => t.function.name)).toEqual(
      kind === "uncertain" ? [] : kind === "no" ? ["end_call"] : ["note_item", "end_call"]);
    const transcript = `キャラクター: ${ask.text}\n本人: ${line}`;
    const items = await brain.review(session.userId, session.callId, [candidate.id], transcript);
    assert(items);
    expect(items).toHaveLength(kind === "yes" ? 1 : 0);
    if (kind === "uncertain") {
      expect(response.text).toContain("この時間でいい？");
      expect(response.text).not.toContain("確認");
    }
    expect(records()[1]?.confirmed).toBe(kind === "yes" ? candidate.id : undefined);
  });
}

it("短い通話は最初の返事から30秒を数え、31秒目も出した案の合意を受け取る", async () => {
  const { turn, records, session } = await liveCall(true);
  const fetcher = vi.spyOn(globalThis, "fetch");
  const open = await turn();
  const clock = vi.spyOn(Date, "now").mockReturnValue(session.startedAt + 31_000);
  const ask = await turn(character(open.text), human("15分後"));
  expect(ask.text).toContain("9時15分");
  expect(records().map(r => r.stage)).toEqual(["open", "ask"]);
  clock.mockReturnValue(session.startedAt + 62_000);
  const closed = await turn(character(open.text), human("15分後"), character(ask.text), human("はい"));
  expect(closed.content.at(-1)).toBe(GOODBYE);
  expect(closed.tools.map(t => t.function.name)).toEqual(["note_item", "end_call"]);
  expect(records()[2]?.stage).toBe("close");
  expect((await turn(human("15分後"))).tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(records()[3]?.proposal).toBeUndefined();
  expect(fetcher).not.toHaveBeenCalled();
});

it("短い通話の同意は別れのあとに記録と終了をこの順で返す", async () => {
  const { turn, records } = await liveCall(true);
  const ask = await turn(human("15分後"));
  const candidate = records()[0]?.proposal;
  assert(candidate?.effect);
  const closed = await turn(character(ask.text), human("はい。"));
  expect(closed.content.at(-1)).toBe(GOODBYE);
  expect(closed.tools.map(t => t.function.name)).toEqual(["note_item", "end_call"]);
  expect(records()[1]).toMatchObject({ stage: "close", confirmed: candidate.id });
});

it("短い電話で試算中に30秒を過ぎたら結果を読まず、終了だけを返す", async () => {
  const { turn, session, brain, records } = await liveCall(true);
  const clock = vi.spyOn(Date, "now").mockReturnValue(session.startedAt);
  await brain.begin([human("相談")]);
  clock.mockReturnValue(session.startedAt + 29_900);
  const use = brain.use.bind(brain);
  vi.spyOn(brain, "use").mockImplementation(async (...args) => {
    const result = await use(...args);
    clock.mockReturnValue(session.startedAt + 30_001);
    return result;
  });
  const closed = await turn(human("15分後"));
  expect(closed.content).toEqual([CHECKING, GOODBYE]);
  expect(closed.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(records()[0]?.stage).toBe("close");
  expect(records()[0]?.proposal).toBeUndefined();
});

it("短い電話で作業をやめる意思と電話自体を断る返事を尊重する", async () => {
  const { turn, records } = await liveCall(true);
  const answer = await turn(human("今日はやめる"));
  expect(answer.text).toBe("分かった、またあとで。");
  expect(answer.tools.map(t => t.function.name)).toEqual(["end_call"]);
  const closed = await turn(human("いいえ"));
  expect(closed.content).toEqual(["分かった、またあとで。"]);
  expect(closed.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(records()[1]?.metrics.tools).toEqual([]);
});

it("上流が無言でも先に相づちを受け取れる。先読みが破棄されたら上流を止め、記録を残さない", async () => {
  const { post, records } = await liveCall();
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ cancel });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));
  const started = Date.now();
  const response = await post(human("相談"));
  const reader = response.body?.getReader();
  assert(reader);
  const piece = await reader.read();
  const first = z.instanceof(Uint8Array).parse(piece.value);
  expect(new TextDecoder().decode(first)).toContain(ACKNOWLEDGE);
  expect(Date.now() - started).toBeLessThan(4000);
  await reader.cancel();
  expect(cancel).toHaveBeenCalledOnce();
  expect(records()).toEqual([]);
});

it.each(["end_call", "skip_turn"])("ElevenLabs が指定した %s は元の呼び出し ID で返す", async name => {
  const { turn } = await liveCall();
  const args = { reason: "requested" };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(modelTool(name, args, "original"));
  const result = await turn(human("少し考えたい"));
  expect(result.tools).toEqual([{ id: "original", function: { name, arguments: JSON.stringify(args) } }]);
  if (name === "end_call") expect(result.content.at(-1)).toBe(GOODBYE);
});

it("終わりたい人には提案も問い返しもせず、先に別れの一言を流す", async () => {
  const { turn } = await liveCall();
  const fetcher = vi.spyOn(globalThis, "fetch");
  const result = await turn(human("電話を切って"));
  expect(result.content).toEqual([GOODBYE]);
  expect(result.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(fetcher).not.toHaveBeenCalled();
});
