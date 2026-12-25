import { afterEach, expect, it, vi } from "vitest";
import { exampleSession } from "./call-brain-fixture";
import { delta, modelText, modelTool, sse } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  "なるほどね。いつならできそう？", "疲れとるんやね。いつならできそう？",
  "うん、分かった。いつならできそう？", "ごめんね。いつならできそう？",
  "そっか。いつならできそう？", "いつならできそう？", "いつならできそう？無理せんでね。",
  "いつならできそう？そっか。", "貧血やよ。いつならできそう？あと30分。",
])("短い電話で質問を読み上げたら差し替えも終話もせず返事を待つ %s", async output => {
  const { turn, records } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText(output.slice(0, 4), output.slice(4)));
  const answer = await turn(human("どうしようかな"));
  expect(answer.text).toContain("いつならできそう？");
  expect(answer.text).not.toMatch(/もう少し聞かせて|決めつけずに|確かめてから|またね|疲れ|貧血|30分|無理せん/u);
  expect(answer.tools).toEqual([]);
  expect(records()[0]?.stage).toBe("ask");
});

it.each([true, false])("上流が質問のあとで終了を指示しても返事を待つ。短い電話 %s", async short => {
  const { turn } = await liveCall(short);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([
    delta("いつならできそう？"),
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "close", type: "function",
      function: { name: "end_call", arguments: JSON.stringify({ reason: "requested" }) } }] }, finish_reason: "tool_calls" }] },
    "[DONE]",
  ]));
  const answer = await turn(human("どうしようかな"));
  expect(answer.content).toEqual(["いつならできそう？"]);
  expect(answer.tools).toEqual([]);
});

it("短い電話で読み上げた質問のあとに上流が途切れても切らない", async () => {
  const { turn } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([delta("どれからにする？"), "broken"]));
  const answer = await turn(human("どうしようかな"));
  expect(answer.content).toEqual(["どれからにする？"]);
  expect(answer.tools).toEqual([]);
});

it("止めた疑問文の疑問符を、読み上げた質問に数えない", async () => {
  const { turn } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("貧血やない？"));
  const answer = await turn(human("どうしようかな"));
  expect(answer.text).not.toContain("貧血");
  expect(answer.tools.map(t => t.function.name)).toEqual(["end_call"]);
});

it.each([
  ["なるほどね。", "なるほどね。"], ["疲れとるんやね。", ""],
  ["うん、分かった。", "うん、分かった。"], ["ごめんね。", "ごめんね。"],
])("聞こえた相づちと質問だけを残して待つ %s", async (prefix, heard) => {
  const { turn } = await liveCall(true);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText(prefix + "いつならできそう？"));
  const response = await turn(human("どうしようかな"));
  expect(response.text).toBe(heard + "いつならできそう？");
  expect(response.tools).toEqual([]);
});

it("行動の題があるとき低い負担で進み具合を尋ね、端末や上流の項目は増やさない", async () => {
  const session = await exampleSession();
  session.known = ["資料を探す"];
  session.opening = "最初に原稿の話を聞くね。";
  const { turn, records } = await liveCall(false, session);
  const model = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("図はもう選んだ？"));
  const reply = await turn(character(session.opening), human("相談したい"));
  expect(reply.content).toEqual(["図はもう選んだ？"]);
  expect(reply.tools).toEqual([]);
  expect(records()[0]?.metrics.replaced).toBe(0);
  expect(JSON.stringify(model.mock.calls)).not.toContain("actionTitles");
});

it("既知の記憶や冒頭だけを根拠にせず、実際に検索した内容を使って閉じた質問をする", async () => {
  const session = await exampleSession();
  session.known = ["資料を読む"];
  session.opening = "表を作る話をしよう。";
  const { turn } = await liveCall(false, session);
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelText("表は作った？資料は読んだ？"))
    .mockResolvedValueOnce(modelTool("recall", { query: "資料" }))
    .mockResolvedValueOnce(modelText("資料は読んだ？"));
  const first = await turn(character(session.opening), human("どうしよう"));
  expect(first.text).toBe("もう少し聞かせて。");
  const next = await turn(character(session.opening), human("さっきの話"));
  expect(next.text).toBe("資料は読んだ？");
});

it.each(["すぐできるよ。", "明日で間に合う。", "貧血やね。"])("差し替えの文を続けて読まない %s", async output => {
  const { turn, records } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(modelText(output)));
  const lines = [human("聞いて")];
  const first = await turn(...lines);
  lines.push(character(first.text), human("それでね"));
  const second = await turn(...lines);
  expect(second.text).toBe("それで、どうしたい？");
  expect(second.tools).toEqual([]);
  lines.push(character(second.text), human("もう一つ"));
  expect((await turn(...lines)).text).toBe(first.text);
  expect(records().map(t => t.metrics.replaced)).toEqual([1, 1, 1]);
});

it("通常の通話で自然な相づちを確かめ、助言や気持ちの決めつけを足さない", async () => {
  const { turn, session } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch");
  const lines = [character(session.opening)];
  const cases = [
    ["発表の準備が進まない", "なるほどね。それは大変やったね。", "なるほどね。それは大変やったね。"],
    ["先生に何を聞けばいいか分からない", "うん、そういうことか。少しずつでええよ。", "うん、そういうことか。もう少し聞かせて。"],
    ["昨日もやろうとしたんだけど", "話してくれてありがとう。ゆっくりでええよ。", "話してくれてありがとう。ゆっくりでええよ。"],
    ["図のところ", "なるほどね。どこで止まっとる？", "なるほどね。どこで止まっとる？"],
    ["間に合うか不安", "それは不安やね。", "体調のことは決めつけずに聞くね。"],
  ] as const;
  for (const [user, output, heard] of cases) {
    lines.push(human(user));
    model.mockResolvedValueOnce(modelText(output));
    const reply = await turn(...lines);
    expect(reply.text).toBe(heard);
    expect(reply.tools).toEqual([]);
    lines.push(character(reply.text));
  }
});

it.each([
  "それはしんどいね。何がいちばん重い？", "今日はもう休む？", "少し休んでからにする？",
  "授業中なんやね。いつならできそう？", "そっか、授業中やね。いつ終わる？", "授業のあとにする？",
  "無理せんと休んだほうがええよ。寝不足が原因やね。いつやる？",
])("体調や授業の返事では上流の決めつけや次の質問に回さない %s", async output => {
  const { turn } = await liveCall(true);
  const model = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText(output));
  const inClass = output.includes("授業");
  const reply = await turn(human(inClass ? "授業中" : "疲れた"));
  expect(reply.text).toBe(inClass ? "分かった、またあとで。" : "分かった。無理に今やらんでいいよ。予定はアプリで見直そう。");
  expect(reply.tools.map(tool => tool.function.name)).toEqual(["end_call"]);
  expect(model).not.toHaveBeenCalled();
});
