import { projectSchedule } from "@felsmata/rhythm";
import { afterEach, assert, expect, it, vi } from "vitest";
import { prepareCall } from "../../../src/calls/brain/call-brain-session";
import { GOODBYE } from "../../../src/calls/brain/call-brain-speech";
import { exampleCallDay, exampleSession } from "./call-brain-fixture";
import { modelText, modelTool } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import type { NotStarted, StartRecord } from "../../../src/calls/scheduling/ring-decision";
import { DAY, rules, schedulerWithQuestion, start } from "../scheduling/ring-support";
import { instant } from "../../planning/student-day";

afterEach(() => { vi.restoreAllMocks(); });

async function brief(short: "action" | "at_risk" | "before_event") {
  const { context, projection, node, task } = await exampleCallDay();
  const { engine } = projection;
  if (short === "at_risk") engine.tasks.forEach(t => { t.dueAt = Date.parse(instant("09:05")); });
  if (short === "before_event") context.plan.events = context.plan.events.map(event => ({ ...event, start: instant("09:05") }));
  const target = short === "action" ? { actionId: node.id, started: false } : short === "at_risk" ? { taskId: task.id } : undefined;
  const prepared = prepareCall({ ...context, kind: short === "action" ? "nudge" : "checkin" }, {
    opening: "", short, source: { engine, ...projectSchedule(engine) }, target, custom: true,
  });
  if (short !== "before_event") assert(prepared.plan?.candidates.length);
  return liveCall(false, { ...await exampleSession(), ...prepared });
}

const declined = "分かった、またあとで。";
const unwell = "分かった。無理に今やらんでいいよ。予定はアプリで見直そう。";
const endings = [
  { lines: ["はい", "うん、今からやる", "やるよ"], answer: "分かった。" },
  { lines: ["もう始めてるよ", "もうやったよ", "終わったよ", "もう出したよ"], answer: "分かった、ありがとう。" },
  { lines: ["ちょっと無理", "今日は無理", "嫌だ", "やりたくない", "今会議中なんだけど", "無理やって", "今日はやめる"], answer: declined },
  { lines: ["しんどい", "つらい"], answer: unwell },
  { lines: ["今日は電話しないで", "もう電話してこないで"], answer: "分かった、今日はもう電話せんね。通知だけにするよ。" },
];

for (const short of ["action", "at_risk"] as const) {
  for (const { lines, answer } of endings) {
    it.each(lines)(`${short} の「%s」には予定を読み上げずに終える`, async text => {
      const { turn, session, records } = await brief(short);
      const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
      const response = await turn(character(session.opening), human(text));
      expect(response.text).toBe(answer);
      expect(response.tools.map(t => t.function.name)).toEqual(["end_call"]);
      expect(records()[0]?.metrics.tools).toEqual([]);
      expect(fetcher).not.toHaveBeenCalled();
    });
  }

  it.each(["15 分後にする", "午後にしたい", "あとでやる、何時がいい？"])(`${short} の「%s」には検査済みの案を一つ出す`, async text => {
    const { turn, session, records } = await brief(short);
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const response = await turn(character(session.opening), human(text));
    expect(response.text.match(/この案でいい？/gu)).toHaveLength(1);
    expect(records()[0]?.proposal?.taskId).toBe(session.plan?.focus);
    if (short === "at_risk") expect(response.text).toContain("締切を");
    else if (text === "午後にしたい") expect(response.text).toContain("足りない");
    else expect(response.text).toContain("9時15分");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["", "..."])(`${short} で無言「%s」なら一度だけ聞き直す`, async text => {
    const { turn, session } = await brief(short);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const open = character(session.opening);
    const ask = await turn(open, human(text));
    expect(ask.text).toBe("聞こえる？");
    expect(ask.tools).toEqual([]);
    const close = await turn(open, human(text), character(ask.text), human(text));
    expect(close.tools.map(t => t.function.name)).toEqual(["end_call"]);
    expect(close.text).toBe(GOODBYE);
  });

  it(`${short} で判断できないときだけ一度聞き、別の提案をしない`, async () => {
    const { turn, session } = await brief(short);
    const model = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
    const open = character(session.opening);
    const first = human("どうしたらいいのかな");
    const ask = await turn(open, first);
    expect(ask.text).toContain("どこが気になる？");
    const undecided = await turn(open, first, character(ask.text), human("ちょっと迷う"));
    expect(undecided.tools).toEqual([]);
    expect(undecided.text).toBe("いったん決めずにおこう。");
    expect(model).toHaveBeenCalledOnce();
  });
}

it("短い通話で聞き返しの代わりに上流が道具を返しても、実行せずに切る", async () => {
  const { turn, session, records } = await brief("action");
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelTool("propose", { candidateId: session.plan?.candidates[0]?.id }));
  const result = await turn(human("どうしようかな"));
  expect(result.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(records()[0]?.metrics.tools).toEqual([]);
});

it("予定の前に足す作業がなければ「うん」に聞き返さない", async () => {
  const { turn, session } = await brief("before_event");
  expect(session.opening).toContain("追加する作業はない");
  const closed = await turn(character(session.opening), human("うん"));
  expect(closed.text).toBe("分かった。");
  expect(closed.tools.map(t => t.function.name)).toEqual(["end_call"]);
});

it.each([
  "今日はここまで進んだよ", "今日はここまで終わったよ", "区切ってやりたい", "思い切ってやってみる", "張り切ってやったよ",
  "もう締め切ってるやつがある", "動画の頭を切ってつなげるのが残ってる", "先生とはまた今度話す", "この作業はおしまい、次は？",
  "レポートはもういいかな、次は発表", "もう無理かもしれないけど頑張る", "今日はここまで進んだよ。次どうしよう",
  "電話を切ってから原稿を書く", "まだ電話を切らないで", "電話を切るのはいつがいい？",
])("話の途中で終話しない %s", async text => {
  const { turn } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
  const answer = await turn(human(text));
  expect(answer.tools).toEqual([]);
  expect(answer.text).toContain("どこが気になる？");
  expect(model).toHaveBeenCalledOnce();
});

it.each([
  "またね", "じゃあね", "おやすみ", "おやすみなさい", "バイバイ", "切るね", "もう切って", "じゃあ、またね。",
  "うん、じゃあね！", "電話を切る", "通話を終わりたい", "そろそろ電話を切ってください", "もう通話を終わりにして",
])("別れの挨拶か電話を終える依頼だけで終話する %s", async text => {
  const { turn } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const answer = await turn(human(text));
  expect(answer.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(answer.text).toBe(GOODBYE);
  expect(model).not.toHaveBeenCalled();
});

const startNow = [
  "よし、やるか", "今からやるところ", "始めるわ", "おっけー、やる",
  "いまから始めるね", "はいはい、やります", "うん、始めるよ", "とりかかるね",
  "無理ではないよ、今からやる", "もう始めるところだよ",
  "無理じゃない、やるよ", "忙しいけどやる", "しんどいけどやる", "おっけー",
];
const finished = [
  "もうやってるよ", "さっき終わらせた", "もう済んだ", "終わってる",
  "とっくにやった", "できたよ", "もう出してある", "完了",
  "片づいたよ", "ついさっき終わらせたよ", "原稿はさっき出したよ", "さっき提出しました", "もう終わりました",
  "もうやっとるよ",
];
const unavailable = [
  "いやだ", "やだ", "むりむり", "パス",
  "今日はもういいや", "あとにして", "また後で", "今ちょっと",
  "気分じゃない", "ほっといて", "授業中", "運転中",
  "電車の中", "バイト中", "今外にいる", "手が離せない",
  "ごめん、今は授業中", "今日はちょっとパスで", "今ちょうど運転してる", "車を運転しています",
  "人と話してる", "提出したくない", "明日は無理",
  "いま運転しとる", "会議が始まるところ", "それは無理やわ", "今日は休みたい",
];
const condition = [
  "疲れた", "眠い", "だるい", "頭が痛い",
  "熱がある", "気分が悪い", "お腹痛い", "昨日寝てない",
  "少し熱があるんだ", "今日は疲れちゃった",
  "メンタルやばい", "ちょっと吐きそう",
];
const later = [
  "夜にやる", "帰ってからやる", "ご飯のあとで",
  "明日の夕方にやりたい", "晩ご飯を食べてからやる",
  "お昼食べたらやる", "明日の朝やる", "夕方からにしたい",
];
const specific = [
  "30分後でもいい？", "10時からにする", "あとでやる",
  "1時間後にして",
];
const replies = [
  { lines: startNow, expected: "分かった。" },
  { lines: finished, expected: "分かった、ありがとう。" },
  { lines: unavailable, expected: declined },
  { lines: condition, expected: unwell },
];

for (const short of ["action", "at_risk"] as const) {
  for (const { lines, expected } of replies) {
    it.each(lines)(`${short} で「%s」を作業開始、済み、断り、体調に分ける`, async text => {
      const { turn, records, session } = await brief(short);
      const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
      const result = await turn(character(session.opening), human(text));
      expect(result.text).toBe(expected);
      expect(result.tools.map(t => t.function.name)).toEqual(["end_call"]);
      expect(records()[0]?.declined).toBe(expected === declined ? true : undefined);
      expect(model).not.toHaveBeenCalled();
    });
  }

  it.each(later)(`${short} で「%s」なら一度だけ時刻を尋ね、返事の時刻を使う`, async text => {
    const { turn, records, session } = await brief(short);
    const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const input = [character(session.opening), human(text)];
    const result = await turn(...input);
    expect(result.text).toBe("何時ごろにする？");
    expect(result.tools).toEqual([]);
    const response = await turn(...input, character(result.text), human("9時15分"));
    expect(response.text).toContain("この案でいい？");
    expect(records()[1]?.metrics.tools.map(t => t.name)).toEqual(["try_plan"]);
    expect(model).not.toHaveBeenCalled();
  });

  it.each(specific)(`${short} で「%s」はそのまま試算する`, async text => {
    const { turn, records } = await brief(short);
    const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const result = await turn(human(text));
    expect(result.text).toContain("この案でいい？");
    expect(records()[0]?.metrics.tools.map(t => t.name)).toEqual(["try_plan"]);
    expect(model).not.toHaveBeenCalled();
  });
}

it.each(["まだやってない", "やったことない", "終わってない", "まだ始めてない", "全然終わらない",
  "やってられない", "あとではやらない", "さっき始めようとした", "やめないよ", "さっき",
  "体調は悪くないよ", "もうつらくない", "終わったわけじゃない", "明日にはやりたくない", "終わらせたくない",
  "まだやっとらん"])(
  "まだ済んでいない・取り消した時刻・否定した体調で済みや試算を返さない %s", async text => {
    const { turn, records } = await brief("action");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
    const response = await turn(human(text));
    expect(response.text).not.toMatch(/ありがとう|無理に今|この案でいい/u);
    expect(records()[0]?.metrics.tools).toEqual([]);
    expect(records()[0]?.confirmed).toBeUndefined();
  });

it.each(["出したかった", "終わったかも", "やったと思う", "終わった？", "提出できたはず"])(
  "完了か迷う「%s」は一度だけ尋ね、答えを待って済みと受け取る", async text => {
    const { turn } = await brief("action");
    const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const first = human(text);
    const question = await turn(first);
    expect(question.text).toBe("もう終わった？");
    expect(question.tools).toEqual([]);
    const yes = await turn(first, character(question.text), human("うん"));
    expect(yes.text).toBe("分かった、ありがとう。");
    expect(yes.tools.map(t => t.function.name)).toEqual(["end_call"]);
    expect(model).not.toHaveBeenCalled();
  });

it.each(["しつこい", "夜にやる", "終わったかも"])("聞き直しのあとの曖昧な返事で決めたり切ったりしない %s", async text => {
  const { turn } = await brief("action");
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const first = human(text);
  const question = await turn(first);
  const next = await turn(first, character(question.text), human("わからない"));
  expect(next.text).not.toBe(question.text);
  expect(next.tools).toEqual([]);
  expect(next.text).not.toMatch(/ありがとう|通知だけ|確認に/u);
  expect(model).not.toHaveBeenCalled();
});

it("行動の声かけでの断りだけを、その行動の「今はしない」として記録する", async () => {
  const { turn, session, bindings, brain } = await brief("action");
  const target = session.plan?.target;
  assert(target && "actionId" in target);
  const notStarted = vi.fn<(input: NotStarted) => Promise<string>>(() => Promise.resolve("keep"));
  Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => ({ notStarted }) } });
  const before = Date.now();
  await turn(character(session.opening), human("今ちょっと"));
  await brain.finish(crypto.randomUUID(), session.callId);
  expect(notStarted).not.toHaveBeenCalled();
  await brain.finish(session.userId, session.callId);
  await brain.finish(session.userId, session.callId);
  expect(notStarted.mock.calls.map(([input]) => input.actionId)).toEqual([target.actionId]);
  const said = notStarted.mock.calls[0]?.[0].declinedAt;
  expect(said !== undefined && before <= said && said <= Date.now()).toBe(true);
});

it("同じ通話で2回断ったら、あとの断りの時刻を予約へ渡す", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const { turn, session, bindings, brain } = await brief("action");
  const notStarted = vi.fn<(input: NotStarted) => Promise<string>>(() => Promise.resolve("keep"));
  Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => ({ notStarted }) } });
  const lines = [character(session.opening), human("今は無理")];
  const reply = await turn(...lines);
  now.mockReturnValue(start + 8_000);
  await turn(...lines, character(reply.text), human("ごめん、今は無理"));
  await brain.finish(session.userId, session.callId);
  expect(notStarted.mock.calls.map(([input]) => input.declinedAt)).toEqual([start + 8_000]);
});

it("断りを予約へ渡せなかったら通話の記録を残し、終了の送り直しでもう一度渡す", async () => {
  const { turn, session, bindings, brain } = await brief("action");
  const notStarted = vi.fn<(input: NotStarted) => Promise<string>>(() => Promise.resolve("keep"))
    .mockRejectedValueOnce(new Error("scheduler_unavailable"));
  Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => ({ notStarted }) } });
  await turn(character(session.opening), human("今ちょっと"));
  await expect(brain.finish(session.userId, session.callId)).rejects.toThrow("scheduler_unavailable");
  await brain.finish(session.userId, session.callId);
  await brain.finish(session.userId, session.callId);
  expect(notStarted).toHaveBeenCalledTimes(2);
});

it.each([["別れの一言が続いた", false], ["3分を過ぎてから終了が届いた", true]] as const)(
  "断ったあとに%sときも、その行動の「今はしない」を一度だけ記録する", async (_, late) => {
    const { turn, session, bindings, brain } = await brief("action");
    const target = session.plan?.target;
    assert(target && "actionId" in target);
    const notStarted = vi.fn<(input: NotStarted) => Promise<string>>(() => Promise.resolve("keep"));
    Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => ({ notStarted }) } });
    const lines = [character(session.opening), human("今ちょっと")];
    const reply = await turn(...lines);
    if (late) vi.spyOn(Date, "now").mockReturnValue(session.expiresAt);
    else await turn(...lines, character(reply.text), human("うん、ごめんね"));
    await brain.finish(session.userId, session.callId);
    await brain.finish(session.userId, session.callId);
    expect(notStarted.mock.calls.map(([input]) => input.actionId)).toEqual([target.actionId]);
    expect(notStarted.mock.calls[0]?.[0].declinedAt).toBeLessThan(session.expiresAt);
  });

it.each([["同じ日の90分後", 90 * 60_000, "2026-12-08", true], ["翌朝", DAY - 10 * 60_000, "2026-12-09", false]] as const)(
  "%sに終了が届いても、断った時刻で記録し、次の日に置き直した同じ行動は断ったことにしない", async (_, delay, planDate, recorded) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    const { turn, session, bindings, brain } = await brief("action");
    const target = session.plan?.target;
    assert(target && "actionId" in target);
    const { actionId } = target;
    const taskId = crypto.randomUUID();
    const { object, values } = await schedulerWithQuestion(bindings);
    const plan = (date: string, at: number) => rules({ ladder: { plan: {
      date, blocks: [{ actionId, taskId, start: at, mustToday: true }],
      outlooks: [{ taskId, todayMinutes: 25, dueAt: at + 180 * 60_000, outlook: "tight" }],
    } } });
    await object.setRules(plan("2026-12-08", start));
    Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => object } });
    await turn(character(session.opening), human("運転中"));
    now.mockReturnValue(start + delay);
    if (!recorded) await object.setRules(plan(planDate, start + DAY));
    await brain.finish(session.userId, session.callId);
    const starts = (values.get("starts") ?? []) as StartRecord[];
    expect(starts.filter(row => row.declined).map(row => [row.at, row.declinedAt])).toEqual(recorded ? [[start, start]] : []);
  });

it("「運転中」で終えた通話は、対象の行動と断った時刻を次の声かけに引き継ぐ", async () => {
  vi.spyOn(Date, "now").mockReturnValue(start);
  const { turn, session, bindings, brain } = await brief("action");
  const target = session.plan?.target;
  assert(target && "actionId" in target);
  const { actionId } = target;
  const taskId = crypto.randomUUID();
  const { object, values } = await schedulerWithQuestion(bindings);
  await object.setRules(rules({ ladder: { plan: {
    date: "2026-12-08", blocks: [{ actionId, taskId, start, mustToday: true }],
    outlooks: [{ taskId, todayMinutes: 25, dueAt: start + 180 * 60_000, outlook: "tight" }],
  } } }));
  Object.assign(bindings, { CALL_SCHEDULER: { idFromName: (id: string) => id, get: () => object } });
  const reply = await turn(character(session.opening), human("運転中"));
  expect(reply.text).toBe(declined);
  await brain.finish(session.userId, session.callId);
  expect(values.get("starts")).toMatchObject([{ actionId, taskId, declined: true, declinedAt: start }]);
});

it.each(["夜にやる", "帰ってからやる", "ご飯のあとで"])("通常の電話でも「%s」だけで時刻を推測しない", async text => {
  const { turn, records } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const first = human(text);
  const question = await turn(first);
  expect(question.text).toBe("何時ごろにする？");
  const reply = await turn(first, character(question.text), human("9時15分"));
  expect(records()[1]?.metrics.tools.map(t => t.name)).toEqual(["try_plan"]);
  if (text === "夜にやる") expect(reply.text).not.toContain("今日9時15分から");
  else expect(reply.text).toContain("今日9時15分から");
  expect(model).not.toHaveBeenCalled();
});

it.each(["夜にやる", "明日の朝やる"])("聞き返しの前の「%s」を踏まえて、今日の朝に読み替えない", async text => {
  const { turn } = await brief("action");
  const first = human(text);
  const question = await turn(first);
  const reply = await turn(first, character(question.text), human("9時15分"));
  expect(reply.text).not.toContain("今日9時15分から");
  expect(reply.text).toContain("締切");
});

it.each(["終わったかも", "しつこい"].flatMap(text => ["いいえ", "いや", "いえ", "ちがう"].map(denial => [text, denial] as const)))(
  "「%s」の確認に対する「%s」を、行動の断りと混同しない", async (text, denial) => {
    const { turn, records } = await brief("action");
    const first = human(text);
    const question = await turn(first);
    const reply = await turn(first, character(question.text), human(denial));
    expect(records()[1]?.declined).toBeUndefined();
    expect(reply.text).toBe("分かった。");
    expect(reply.tools).toEqual([]);
  });

it.each(["いいえ", "いや", "いえ"])("案への「%s」は案を見送って終えるだけで、行動の断りとして記録しない", async denial => {
  const { turn, session, records } = await brief("action");
  const lines = [character(session.opening), human("15 分後にする")];
  const offer = await turn(...lines);
  expect(offer.text).toMatch(/この案でいい？$/u);
  const reply = await turn(...lines, character(offer.text), human(denial));
  expect(reply.text).toBe("分かった。");
  expect(records().some(row => row.declined)).toBe(false);
});

it.each([
  "今日はここまで進んだよ", "区切ってやりたい", "電話を切る前に確認したい", "電話が終わったらやる",
  "先生との電話を終える", "母さんとの電話が終わったらやる", "通話を終えてからやる",
  "じゃあね、で終わるスライドにする", "バイバイって言われた", "先方との通話を終了して",
  "この電話を切りたくない", "資料を切って", "画面の「電話を切る」",
])("発話全体がこの通話の終話依頼でない限り、話を続ける %s", async line => {
  const { turn } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
  const reply = await turn(human(line));
  expect(reply.tools).toEqual([]);
  expect(reply.text).toBe("どこが気になる？");
});

it.each(["そろそろ切るね", "電話切るね", "もう切って", "切って", "ばいばい", "じゃあまた", "またあとでね",
  "それじゃあまたね", "おやすみ", "この電話もう終わりにして", "電話を切って", "もう電話を終わりにしたい", "通話を切ってくれる？"])(
  "この通話への終話依頼と別れの挨拶を受ける %s", async line => {
    const { turn } = await liveCall();
    const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
    const reply = await turn(human(line));
    expect(reply.tools.map(t => t.function.name)).toEqual(["end_call"]);
    expect(reply.text).toBe(GOODBYE);
    expect(model).not.toHaveBeenCalled();
  });

it.each(["別の原稿はさっき出したよ", "原稿は終わったわけじゃないよ", "今は運転していない", "家族が今運転してる",
  "原稿は提出しましたって先生が言ってた", "今は授業中じゃない", "少し疲れたけど平気", "今日は疲れてないよ",
  "家族が運転しとる", "会議が始まるのは明日"])(
  "別の行動や人、打ち消しを落として終話しない %s", async text => {
    const { turn, records } = await brief("action");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("どこが気になる？"));
    const response = await turn(human(text));
    expect(response.tools).toEqual([]);
    expect(records()[0]?.declined).toBeUndefined();
  });
