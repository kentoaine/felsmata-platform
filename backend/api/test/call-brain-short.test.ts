import { projectSchedule } from "@felsmata/rhythm";
import { afterEach, assert, expect, it, vi } from "vitest";
import { prepareCall } from "../src/call-brain-session";
import { GOODBYE } from "../src/call-brain-speech";
import { exampleCallDay, exampleSession } from "./call-brain-fixture";
import { modelText, modelTool } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import { instant } from "./student-day";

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

const endings = [
  { lines: ["はい", "うん、今からやる", "やるよ"], answer: "分かった。" },
  { lines: ["もう始めてるよ", "もうやったよ", "終わったよ", "もう出したよ"], answer: "分かった、ありがとう。" },
  { lines: ["ちょっと無理", "今日は無理", "嫌だ", "やりたくない", "今会議中なんだけど", "無理やって", "今日はやめる"], answer: GOODBYE },
  { lines: ["しんどい", "つらい"], answer: "分かった。無理せんでね。" },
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
    const close = await turn(open, first, character(ask.text), human("ちょっと迷う"));
    expect(close.tools.map(t => t.function.name)).toEqual(["end_call"]);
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
