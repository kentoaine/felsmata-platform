import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { requestsQuiet } from "../../../src/calls/brain/call-brain-short";
import { character, human, liveCall } from "./call-brain-worker";
import { request, userId } from "../../groups/group-request";
import { server } from "../../planning/question-api";
import { env, rules, schedulerWithQuestion, start, token } from "../scheduling/ring-support";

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
  const finish = (transcript: string, scheduler: object) => request("POST", "/v1/calls/" + id + "/finish", { transcript }, {
    bindings: { OPENAI_API_KEY: "fixture", OPENAI_MODEL: "model", CALL_SCHEDULER: { idFromName: () => userId, get: () => scheduler } },
  });
  return Object.assign(finish, { summarized: () => db.mock.calls.some(([url]) => url.hostname === "api.openai.com") });
}

const quietDay = () => Promise.resolve("2026-12-08");

it.each([
  ["本人: 電話せんといて", false],
  [`本人: もしもし\n本人: しつこい\nキャラクター: ${ask}\n本人: うん`, false],
  ...["ええよ", "そうして", "オッケー"].map(reply => [`本人: しつこい\nキャラクター: ${ask}\n本人: ${reply}`, false] as const),
  ["本人: 原稿を書く\n本人: 電話は明日にして", true],
  [`本人: しつこい\nキャラクター: ${ask}\n本人: ええよ\n本人: 原稿は明日書く`, true],
  [`本人: しつこい\nキャラクター: ${ask}\n本人: ええよ\n原稿は明日書く`, true],
  ["本人: 今日は電話\nしないで", false],
  ["本人: 今日は電話しないで。", false],
  ["本人: 原稿を書く。今日は電話しないで。", true],
] as const)("電話を控える頼みとその確認への返事だけの通話は、要約に送らずに閉じる %s", async (transcript, summarized) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const call = legacy(start);
  const response = await call(transcript, { quietFromCall: () => Promise.resolve(), quietDay });
  const closed = z.object({ quietPlanDate: z.string(), call: z.object({ ended_at: z.string() }) }).safeParse(await response.json());
  expect(closed.data?.quietPlanDate).toBe("2026-12-08");
  expect(call.summarized()).toBe(summarized);
});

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
  ["本人: 先生に\n電話しないで\nって言われた", false],
  ["本人: 今日は電話\nしないで", true],
  ["本人: 今日は\n電話しないで", true],
  ["本人: 今は会議中です。\n今日は電話しないで。", true],
  ["本人: 今は会議中です。今日は電話しないで。", true],
  ["本人: 今日は電話しないで。ありがとう。", true],
  ["本人: 今日は電話\nしないで\nって先生に言われた。", false],
  ["本人: 今日は電話\nしないで\n済んだ。", false],
  ["本人: 今日は電話\nキャラクター: うん\n本人: しないで", false],
  ["本人: 先生に「今日は電話しないで。」って言われた", false],
] as const)("従来の通話の終了でも本人の依頼だけを拾い、静かにした日だけを返す %s", async (transcript, active) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const quietFromCall = vi.fn(() => Promise.resolve());
  const response = await legacy(start - 60_000)(transcript, { quietFromCall, quietDay });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(quietFromCall.mock.calls).toEqual(active ? [[expect.any(String), start - 60_000]] : []);
  if (active) expect(body).toMatchObject({ quietPlanDate: "2026-12-08", transcript: "" });
  else expect(body).not.toHaveProperty("quietPlanDate");
});

it.each([
  ["本人: 電話せんといて", "2026-12-08", true],
  ["本人: 電話せんといて", undefined, true],
  ["本人: 原稿を書く", "2026-12-08", false],
] as const)("終わった通話の終了を送り直しても静かな日は置かず、いまの静かな日だけを返す %s 予約側の答え %s", async (transcript, stored, asked) => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const quietFromCall = vi.fn(() => Promise.resolve());
  const response = await legacy(start, start + 60_000)(transcript, { quietFromCall, quietDay: () => Promise.resolve(stored) });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(quietFromCall).not.toHaveBeenCalled();
  if (asked && stored) expect(body).toMatchObject({ quietPlanDate: stored, transcript: "" });
  else expect(body).not.toHaveProperty("quietPlanDate");
});

it.each(["本人が電話を再開したら", "計画日が替わったら"])("終わった通話の送り直しで、確かめていない項目を読む間に%s、応答に静かな日を入れない", async change => {
  const began = Date.parse("2026-12-08T03:59:00+09:00");
  vi.useFakeTimers({ toFake: ["Date"], now: began + 59_000 });
  const { object } = await schedulerWithQuestion({ ...await env("QUIETRESENT"), TIME_ZONE: "Asia/Tokyo" });
  await object.setRules(rules());
  await object.quietFromCall(crypto.randomUUID(), began);
  const finish = legacy(began, began + 30_000);
  const db = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/fm_call_items") && url.searchParams.get("accepted") === "is.null") {
      await new Promise(resolve => { setTimeout(resolve, 5); });
      if (change === "本人が電話を再開したら") await object.resumeCalls();
      else vi.setSystemTime(began + 61_000);
    }
    return db(input, init);
  });
  const response = await finish("本人: 今日は電話しないで", object);
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("quietPlanDate");
});

it.each(["本人が電話を再開したら", "計画日が替わったら"])("要約を待つ間に%s、遅れて返す応答に静かな日を入れない", async change => {
  const began = Date.parse("2026-12-08T03:59:00+09:00");
  vi.useFakeTimers({ toFake: ["Date"], now: began + 59_000 });
  const { object, values } = await schedulerWithQuestion({ ...await env("QUIETLATE"), TIME_ZONE: "Asia/Tokyo" });
  await object.setRules(rules());
  const finish = legacy(began);
  const db = globalThis.fetch;
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  let reached: () => void = () => undefined;
  const summarizing = new Promise<void>(resolve => { reached = resolve; });
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    if (new URL(input).hostname === "api.openai.com") {
      reached();
      await held;
    }
    return db(input, init);
  });
  const slow = finish("本人: 原稿を明日までに出す\n本人: 今日は電話しないで", object);
  await summarizing;
  expect(values.get("quietPlanDate")).toBe("2026-12-07");
  if (change === "本人が電話を再開したら") await object.resumeCalls();
  else vi.setSystemTime(began + 61_000);
  release();
  const response = await slow;
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("quietPlanDate");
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
