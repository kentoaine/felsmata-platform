import { expect, it } from "vitest";
import { callPrompt, spokenChoice } from "../src/call-day-answer";
import type { Choice, Question } from "../src/day-questions";
import { sha256Hex } from "../src/hash";
import { instant } from "./student-day";

const now = Date.parse(instant("09:00"));
const zone = "Asia/Tokyo";
const task = { id: crypto.randomUUID(), updated_at: instant("08:50") };
const contextId = crypto.randomUUID();
const promptId = crypto.randomUUID();
const start = Date.parse(instant("17:00"));
const end = Date.parse(instant("18:00"));
const range = String(start) + "-" + String(end);

async function prompt(topic: Question["topic"], choices: Choice[]) {
  const id = topic === "evening" ? "evening-2026-12-07" : topic + "-" + promptId;
  const stored = await callPrompt({
    question: { id, topic, text: "この時間は空ける？", options: [], contact: true },
    choices,
  });
  if (!stored) throw new Error("通話の質問がない");
  return stored;
}

async function deadline(topic: "task" | "shortage") {
  const due = Date.parse(instant("09:30"));
  return prompt(topic, [{
    id: (topic === "task" ? "due-" : "ask-") + String(due), label: "締切を相談して今日9時半に決まった",
    effect: { task: { ...task, due_at: new Date(due).toISOString() },
      question: topic === "task" ? { id: promptId, option: 1 } : undefined },
  }]);
}

it.each(["task", "shortage"] as const)("%s の選択肢と違う締切も本人が決めた日時だけを確認に出す", async topic => {
  const current = await deadline(topic);
  const answer = await spokenChoice(current, ["キャラクター: 今日9時半？", "本人: 締切を相談して明日17時に決まった。"], now, zone);
  const due = "2026-12-08T08:00:00.000Z";
  expect(answer?.record.effect.task).toEqual({ ...task, due_at: due });
  expect(answer?.record.effect.question).toEqual(topic === "task" ? { id: promptId, answer: "2026年12月8日17時" } : undefined);
  expect(answer?.record.hash).toBe(await sha256Hex(current.id + "/" + (topic === "task" ? "due-" : "ask-") + String(Date.parse(due))));
  expect(answer?.label).toContain("12月8日17時");
});

it.each(["", "はい", "1番", "締切を相談する", "明日17時に相談する", "明日17時かも", "来週", "一旦そのまま", "明日17時か18時", "やめて", "明日17時に決まった\n本人: やっぱりやめる"])(
  "キャラクターの案と「%s」から決まっていない締切を作らない", async speech => {
    for (const topic of ["task", "shortage"] as const) {
      const current = await deadline(topic);
      expect(await spokenChoice(current, ["キャラクター: 今日9時半？", ...speech.split("\n").map((line, i) => (i ? "" : "本人: ") + line)], now, zone)).toBeUndefined();
    }
  },
);

it.each([
  ["task", "count-4", "4枚で計算", "４枚でお願いします"],
  ["task", "first-1", "資料から", "資料から始める"],
  ["shortage", "prep-" + task.id, "「見出し」の下準備をAIに任せ、確認に5分残す", "下準備をAIに任せる"],
  ["shortage", "move-" + task.id, "「片付け」の開始指定を外して後に回す", "片付けを後に回す"],
  ["context", "accept", "この時間を空ける", "空けて"],
  ["context", "accept", "この時間を空ける", "はい、そこは空けといて。"],
  ["context", "accept", "この時間を空ける", "その時間を空けておいて"],
  ["context", "accept", "作業を避ける", "避けて"],
  ["context", "accept", "軽い作業を優先する", "軽い作業を優先して"],
  ["context", "decline", "入れない", "入れないで"],
] as const)("%s の選択肢 %s を一つに絞れるときだけ取り出す", async (topic, id, label, speech) => {
  const option = { id, label, effect: topic === "context" ? { context: { id: contextId, accept: id === "accept" } } : { task } };
  const current = await prompt(topic, [option]);
  const answer = await spokenChoice(current, ["本人: " + speech], now, zone);
  expect(answer?.record).toEqual({ id: current.id, hash: await sha256Hex(current.id + "/" + id), effect: option.effect });
  expect(await spokenChoice(current, ["キャラクター: " + speech], now, zone)).toBeUndefined();
  expect(await spokenChoice(current, ["本人: " + speech + "かも"], now, zone)).toBeUndefined();
});

it("時間帯の希望と逆の返事や取り消しを承認にしない", async () => {
  const current = await prompt("context", [{ id: "accept", label: "作業を優先する", effect: { context: { id: contextId, accept: true } } }]);
  for (const speech of ["空けて", "作業を避けて", "やっぱりやめる", "優先しないで", "優先して、いややめとく"]) {
    expect(await spokenChoice(current, ["本人: " + speech], now, zone)).toBeUndefined();
  }
});

it("下準備の対象が二つあれば『AIに任せる』だけで選ばない", async () => {
  const current = await prompt("shortage", ["見出し", "要約"].map(title => ({
    id: "prep-" + crypto.randomUUID(), label: "「" + title + "」の下準備をAIに任せ、確認に5分残す", effect: { task },
  })));
  expect(await spokenChoice(current, ["本人: AIに任せる"], now, zone)).toBeUndefined();
  expect((await spokenChoice(current, ["本人: 要約の下準備をAIに任せる"], now, zone))?.label).toContain("要約");
});

it("夕方の候補時刻は保存せず、聞いた時間と一致するときだけ端末に戻す", async () => {
  const current = await prompt("evening", [{ id: "busy-" + range, label: "予定がある", effect: {},
    time: { structured: { start: new Date(start).toISOString(), end: new Date(end).toISOString() } } }]);
  expect(JSON.stringify(current)).not.toMatch(/17時|18時|T08:00|T09:00|busy-/u);
  expect(JSON.stringify(current)).not.toContain(String(start));
  expect(JSON.stringify(current)).not.toContain(String(end));
  const hear = (window: string) => spokenChoice(current, ["キャラクター: " + window + "に予定はある？", "本人: 予定があるよ。"], now, zone);
  expect((await hear("17時から18時"))?.local).toEqual({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
  expect((await hear("17時から18時に「10時の会議の資料」を入れたけど、ほか"))?.local)
    .toEqual({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
  expect(await hear("17時から19時")).toBeUndefined();
  expect(await hear("夕方")).toBeUndefined();
});

it.each([
  [["うん、大丈夫。", "空けて", "ありがとう、おやすみ"], "accept"],
  [["今日はいい天気だね", "空けておいて", "じゃあまたね"], "accept"],
  [["うーん、どうかな", "入れないで", "よろしくお願いします"], "decline"],
])("前後に雑談や挨拶があっても、はっきり言った答え %j を取り出す", async (speech, key) => {
  const current = await prompt("context", [
    { id: "accept", label: "この時間を空ける", effect: { context: { id: contextId, accept: true } } },
    { id: "decline", label: "入れない", effect: { context: { id: contextId, accept: false } } },
  ]);
  const answer = await spokenChoice(current, speech.map(line => "本人: " + line), now, zone);
  expect(answer?.record.hash).toBe(await sha256Hex(current.id + "/" + key));
});

it.each([["空けて", "入れないで"], ["空けて", "やっぱりやめる"], ["空けて", "いや、違う"], ["空けて", "待って"], ["空けて", "19時からにして"]])(
  "「%s」の後に「%s」と言えば、答えを決めつけない", async (...speech) => {
    const current = await prompt("context", [
      { id: "accept", label: "この時間を空ける", effect: { context: { id: contextId, accept: true } } },
      { id: "decline", label: "入れない", effect: { context: { id: contextId, accept: false } } },
    ]);
    expect(await spokenChoice(current, speech.map(line => "本人: " + line), now, zone)).toBeUndefined();
  },
);

it.each([
  ["うん、バイトがある", "busy"], ["友だちとご飯が入ってる", "busy"], ["予定は特にないよ", "free"],
  ["時間はある", undefined], ["余裕がある", undefined], ["19時からバイトがある", undefined], ["ある？", undefined],
])("夕方の答え「%s」を %s と読む", async (speech, key) => {
  const current = await prompt("evening", [
    { id: "busy-" + range, label: "予定がある", effect: {} }, { id: "free-" + range, label: "空いている", effect: {} },
  ]);
  const answer = await spokenChoice(current, ["キャラクター: 17時から18時に予定はある？", "本人: " + speech], now, zone);
  expect(answer?.record.hash).toBe(key && await sha256Hex(current.id + "/" + key + "-" + range));
});
