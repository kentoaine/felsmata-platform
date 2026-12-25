import { afterEach, expect, it, vi } from "vitest";
import { delta, modelText, sse } from "./call-brain-sse";
import { human, liveCall } from "./call-brain-worker";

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
