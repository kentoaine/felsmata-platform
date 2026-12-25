import { projectSchedule, verifyDecision } from "@felsmata/rhythm";
import { assert, expect, it } from "vitest";
import { summarizeCall, type EarlierPlacement } from "../src/call-brain-context";
import { checkedPlan, trialPlan } from "../src/call-brain-plan";
import { checkSentence, splitSentences } from "../src/call-brain-speech";
import { buildDayPlan } from "../src/day-plan";
import { fakeNode } from "./fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "./task-tree-api";

async function setup() {
  const task = taskRow({ title: "原稿", load: "light", due_at: instant("09:55") });
  const node = fakeNode(task, "図を選ぶ", { minutes: 20, minutes_source: "stated", splittable: false });
  const input = {
    ...studentDay("09:00", "usual"), tasks: [task], events: [{ title: "非公開の用件", start: instant("10:00"), end: instant("11:00") }],
    future: { through: "2026-12-09", calendarChecked: true, busy: [] },
  };
  const plan = await buildDayPlan(input, "call");
  assert(plan.callProjection);
  const projection = plan.callProjection;
  return { projection, task, node, events: input.events };
}

it("そのままの案で間に合うときも、先送りで生じる不足と元の開始を検査して返す", async () => {
  const { projection } = await setup();
  const original = structuredClone(projection);
  const plan = checkedPlan(projection);
  const candidate = plan.candidates[0];
  assert(candidate);
  expect(candidate.speech).toMatch(/図を選ぶ.*20分/u);
  expect(candidate.effect).toMatchObject({ startAt: new Date(instant("09:00")).toISOString() });
  const trial = trialPlan(plan, "t1", "postpone", "明日に回すとどうなる？");
  assert(trial.outcome === "short");
  expect(trial.candidate).toEqual(candidate);
  expect(trial.reason).toMatch(/締切.*\d+分/u);
  expect(projection).toEqual(original);
  expect(trialPlan(plan, "t9", "postpone", "明日")).toEqual({ outcome: "unknown" });
});

it("曖昧な日時や複数の時刻を推測せず、先送りが収まるときは再配置を示す", async () => {
  const { projection } = await setup();
  const plan = checkedPlan(projection);
  for (const line of ["あとで", "朝", "明日か明後日", "9時と10時", "10分後か15分後", "25時"]) {
    expect(trialPlan(plan, "t1", "postpone", line).outcome).toBe("unknown");
  }
  const trial = trialPlan(plan, "t1", "postpone", "15分後");
  assert(trial.outcome === "fits");
  expect(trial.candidate.speech).toMatch(/9時15分.*20分/u);
});

it("不足がある予定は断言せず、全期間で不足がなくなる締切変更だけを仮定の形で示す", async () => {
  const { projection } = await setup();
  const engine = { ...projection.engine, tasks: projection.engine.tasks.map(task => ({ ...task, dueAt: Date.parse(instant("09:05")) })) };
  const plan = checkedPlan({ engine, ...projectSchedule(engine) });
  expect(plan.candidates.some(c => c.kind === "start")).toBe(false);
  const extension = plan.candidates.find(c => c.kind === "deadline");
  assert(extension);
  expect(extension.speech).toContain("できれば");
  expect(extension.effect).toHaveProperty("dueAt");
  const linked = { ...engine, tasks: engine.tasks.map(task => ({ ...task, teamLinked: true })) };
  expect(checkedPlan({ engine: linked, ...projectSchedule(linked) }).candidates.every(c => !c.effect)).toBe(true);
});

it("終了時刻を越しただけでは完了とせず、配置を重複なく数えて明日以降の順を伝える", async () => {
  const { projection, node, task, events } = await setup();
  const engine = { ...projection.engine, days: projection.engine.days.map((day, index) =>
    index ? day : { ...day, free: [], freeMinutes: 0 }),
    tasks: projection.engine.tasks.map(t => ({ ...t, dueAt: Date.parse("2026-12-09T18:00:00+09:00") })),
  };
  const history: EarlierPlacement[] = [
    { step_id: crypto.randomUUID(), outcome: "done", task_id: task.id, done_at: instant("08:30") },
    { step_id: node.id, outcome: "pending", task_id: task.id, done_at: null },
    { step_id: node.id, outcome: "dropped", task_id: task.id, done_at: null },
  ];
  const summary = summarizeCall({ kind: "evening", events, history, projection: { engine, ...projectSchedule(engine) } });
  expect(summary).toMatch(/今日.*2件.*1件.*残り.*1件.*明日以降.*図を選ぶ/u);
  expect(summary).not.toContain("非公開の用件");
});

it("予定前は次の予定の時刻と、その前に収まる一歩だけにする", async () => {
  const { projection, events } = await setup();
  const input = { kind: "checkin", shortCallKind: "before_event", projection, events } as const;
  const summary = summarizeCall(input);
  expect(summary).toMatch(/10時.*予定.*図を選ぶ/u);
  expect(summary).not.toContain("非公開の用件");
  expect(summarizeCall({ ...input, events: [{ start: instant("09:05") }] })).not.toContain("図を選ぶ");
  expect(summarizeCall({ ...input, events: [] })).toContain("未確認");
});

it("検査を通らない配置や危険な題名を読み上げず、候補 ID を作らない", async () => {
  const { projection, events } = await setup();
  const block = projection.decision.blocks[0];
  assert(block);
  block.end = Date.parse(instant("23:30"));
  expect(verifyDecision(projection.engine, projection)).not.toHaveLength(0);
  expect(checkedPlan(projection).candidates).toEqual([]);
  expect(summarizeCall({ kind: "nudge", shortCallKind: "action", projection, events })).not.toContain("図を選ぶ");
});

it("ストリームの途中で区切られた文は終端まで保留する", () => {
  const first = splitSentences("聞いとるよ。あと三十");
  expect(first).toEqual({ complete: ["聞いとるよ。"], pending: "あと三十" });
  const next = splitSentences(first.pending + "分？そうなんや！まだ");
  expect(next).toEqual({ complete: ["あと三十分？", "そうなんや！"], pending: "まだ" });
  expect(checkSentence(next.complete[0] ?? "").code).toBe("number");
  expect(checkSentence("どこが気になっとる？")).toEqual({ text: "どこが気になっとる？" });
});

it.each(["１９時半だよ。", "五月五日。", "水曜にしよう！", "明後日なら。", "ごごさんじ。", "よじはん。", "あとじゅっぷん。", "Monday at noon.", "②で。"])(
  "未検査の日時と数を除く %s", value => {
    expect(checkSentence(value).code).toBe("number");
    expect(checkSentence(value).text).not.toBe(value);
  });

it.each(["寝不足が原因です。", "水を飲めば治るよ。", "風邪です。", "運動したら必ず改善します。"])(
  "健康を断定する発言を除く %s", value => { expect(checkSentence(value).code).toBe("health"); });

it.each(["間に合うよ。", "締切を動かそう。", "原稿から始めよう。", "予定を変更したよ。"])(
  "道具を通さない提案や実行の断言を防ぐ %s", value => { expect(checkSentence(value).code).toBe("unchecked"); });
