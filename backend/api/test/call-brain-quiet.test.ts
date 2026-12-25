import { afterEach, assert, expect, it, vi } from "vitest";
import { requestsQuiet } from "../src/call-brain-short";
import { character, human, liveCall } from "./call-brain-worker";
import { request, userId } from "./group-request";
import { server } from "./question-api";
import { env, rules, schedulerWithQuestion, start, token } from "./ring-support";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const quiet = "分かった、今日はもう電話せんね。通知だけにするよ。";
const ask = "今日はもう電話せんほうがいい？";
const direct = [
  "電話せんといて", "今日はもうかけてこないで", "電話いらない", "今日は静かにして", "もうかけないで",
  "電話やめて", "電話は明日にして", "今日はもう電話いいから", "電話かけてこんといて", "今日は電話せんでええよ",
  "今日は電話しないで", "電話はもういい", "今日は電話しなくていい", "電話しなくていいよ", "今日はそっとしておいて",
  "もう電話してこんで", "今日は電話かけんといて", "電話はやめてほしい", "ごめん、今日は電話やめて",
  "今日はもう電話しないでほしい", "お願いだから電話しないで", "電話しないでって言ったよね", "着信を止めて",
  "今日は鳴らさないで", "電話はしないでね", "もう電話やめてくれる？", "今日はもう電話しないでもらえる？",
  "電話は今日はもう結構です", "通話は今日はいらんよ", "今日はもう電話はええから",
  "通話はいらん", "コールは結構です", "電話は勘弁して", "もう電話してこないで", "鳴らさんといて",
  "今日は電話なしでお願い", "通話は明日でいいよ", "今日はそっとしといて",
];

it.each(direct)("本人の「%s」は予定を動かさずに通知だけにする", async line => {
  const { turn } = await liveCall(true);
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const response = await turn(human(line));
  expect(response.text).toBe(quiet);
  expect(response.tools.map(tool => tool.function.name)).toEqual(["end_call"]);
  expect(response.tools[0]?.function.arguments).toContain("quiet_requested");
  expect(requestsQuiet(line)).toBe(true);
  expect(model).not.toHaveBeenCalled();
});

it.each(["母が電話しないでって言ってた", "先生に電話しないでって言われた", "電話しないで済んだ",
  "電話はやめないで", "電話していい？", "電話しないといけない", "先生にかけないで", "今日はもういいや",
  "電話しないでほしかった", "電話は明日にしないで", "電話を切って", "静かに勉強する",
  "先生との通話は明日でいい", "電話なしで済ませたい"])(
  "人の話や別の用件を静音の依頼にしない %s", line => {
    expect(requestsQuiet(line)).toBe(false);
  });

it.each([true, false])("曖昧な依頼を一度確かめ、直後の肯定だけで通知に替える。短い電話 %s", async short => {
  const { turn } = await liveCall(short);
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const first = human("しつこい");
  const question = await turn(first);
  expect(question.text).toBe(ask);
  expect(question.tools).toEqual([]);
  const confirmed = await turn(first, character(question.text), human("うん"));
  expect(confirmed.text).toBe(quiet);
  expect(confirmed.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(model).not.toHaveBeenCalled();
});

it.each(["いいえ", "うん？", "うん、でも", "しつこい"])("静音を聞き直したあと「%s」で静かにしたり再質問したりしない", async reply => {
  const { turn } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const first = human("電話はちょっと");
  const question = await turn(first);
  expect(question.text).toBe(ask);
  const result = await turn(first, character(question.text), human(reply));
  expect(result.text).not.toMatch(/通知だけ|せんほうがいい/u);
  expect(result.tools.map(t => t.function.arguments).join("")).not.toContain("quiet_requested");
});

function legacy(startedAt: number, endedAt?: number) {
  const { db, calls } = server();
  const id = crypto.randomUUID();
  calls.push({ id, kind: "morning", started_at: new Date(startedAt).toISOString(),
    ended_at: endedAt === undefined ? null : new Date(endedAt).toISOString(), summary: "", conversation_id: null });
  const fallback = db.getMockImplementation();
  assert(fallback);
  db.mockImplementation((url, init) => url.hostname === "api.openai.com"
    ? Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] })
    : fallback(url, init));
  return (transcript: string, scheduler: object) => request("POST", "/v1/calls/" + id + "/finish", { transcript }, {
    bindings: { OPENAI_API_KEY: "fixture", OPENAI_MODEL: "model", CALL_SCHEDULER: { idFromName: () => userId, get: () => scheduler } },
  });
}

it.each([
  ["本人: 電話せんといて", true],
  ["本人: 原稿を書く\n本人: 電話は明日にして", true],
  [`本人: しつこい\nキャラクター: ${ask}\n本人: うん`, true],
  [`本人: しつこい\nキャラクター: ${ask}\n本人: うん？`, false],
  ["本人: しつこい\nキャラクター: ほかにある？\n本人: はい", false],
  ["本人: 母が電話しないでって言ってた", false],
  ["キャラクター: 電話やめて\n本人: はい", false],
  ["本人: 電話しないで済んだ", false],
  ["本人: 先生に電話しないでって言われた", false],
] as const)("従来の通話の終了でも本人の依頼だけを拾い、静かにした日だけを返す %s", async (transcript, active) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const quietFromCall = vi.fn(() => Promise.resolve());
  const response = await legacy(start)(transcript, { quietFromCall });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(quietFromCall).toHaveBeenCalledTimes(active ? 1 : 0);
  if (active) expect(body).toMatchObject({ quietPlanDate: "2026-12-08", transcript: "" });
  else expect(body).not.toHaveProperty("quietPlanDate");
});

it.each([
  ["本人: 電話せんといて", "2026-12-08", true],
  ["本人: 電話せんといて", undefined, false],
  ["本人: 電話せんといて", "2026-12-07", false],
  ["本人: 原稿を書く", "2026-12-08", false],
] as const)("応答が届かず終了を送り直したときも、まだ静かな日だけを同じように返す %s 予約側の静かな日 %s", async (transcript, stored, active) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const quietFromCall = vi.fn(() => Promise.resolve());
  const response = await legacy(start, start + 60_000)(transcript, { quietFromCall, quietDay: () => Promise.resolve(stored) });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(quietFromCall).not.toHaveBeenCalled();
  if (active) expect(body).toMatchObject({ quietPlanDate: "2026-12-08", transcript: "" });
  else expect(body).not.toHaveProperty("quietPlanDate");
});

it("前の計画日の終了が遅れて届いても今日を静かにしない", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const quietFromCall = vi.fn(() => Promise.resolve());
  const response = await legacy(start - 86_400_000)("本人: 電話せんといて", { quietFromCall });
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("quietPlanDate");
  expect(quietFromCall).not.toHaveBeenCalled();
});

it.each([["電話せんといて", "alert"], ["はい", "voip"]])("8:25 の電話で「%s」と返した日の 10:05、13:05、21:00 の声かけ", async (reply, mode) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const at = (offset: number) => start + offset * 60_000;
  const { object, alarmAt } = await schedulerWithQuestion(await env("QUIET"));
  const device = crypto.randomUUID();
  await object.setDevice(token, "production", "voip", device);
  await object.setDevice("cd".repeat(32), "production", "push");
  const blocks = [120, 300].map(offset => ({ actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(offset), mustToday: true }));
  const outlooks = blocks.map(({ taskId }) => ({ taskId, todayMinutes: 25, dueAt: at(480), outlook: "tight" as const }));
  await object.setRules(rules({ morningMinutes: 505, eveningMinutes: 1260,
    ladder: { beforeEventDeviceId: device, plan: { date: "2026-12-08", blocks, outlooks } } }));
  const finish = legacy(at(25));
  const db = globalThis.fetch;
  const sent: [number, string | null][] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const type = new Headers(init?.headers).get("apns-push-type");
    if (!type) return db(input, init);
    if (type !== "background") sent.push([(Date.now() - start) / 60_000, type]);
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  const advance = async (until: number) => {
    for (let alarm = alarmAt(); alarm !== null && alarm <= at(until); alarm = alarmAt()) {
      vi.setSystemTime(alarm);
      const before = sent.length;
      await object.alarm();
      if (sent.length > before && sent.at(-1)?.[1] === "voip") {
        await object.answered(alarm === at(25) ? "morning" : alarm === at(780) ? "evening" : "nudge");
      }
      expect(alarmAt() ?? Infinity).toBeGreaterThan(alarm);
    }
  };
  await advance(25);
  expect(sent).toEqual([[25, "voip"]]);
  vi.setSystemTime(at(28));
  expect((await finish("本人: " + reply, object)).status).toBe(200);
  await advance(840);
  expect(sent.slice(1)).toEqual([[125, mode], [305, mode], [780, mode]]);
});

it.each(["電話はもういいかな？", "コールはちょっと…"])("静音かどうか迷う「%s」は一度確認する", async line => {
  const { turn } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const first = human(line);
  const response = await turn(first);
  expect(response.text).toBe(ask);
  expect(response.tools).toEqual([]);
  const yes = await turn(first, character(response.text), human("はい"));
  expect(yes.text).toBe(quiet);
});
