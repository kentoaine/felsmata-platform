import { projectSchedule, verifyDecision } from "@felsmata/rhythm";
import { assert, expect, it } from "vitest";
import { buildCallVariables, placeChange } from "../../../src/calls/call-context";
import { summarizeCall, type EarlierPlacement } from "../../../src/calls/brain/call-brain-context";
import { checkedPlan, trialPlan, when } from "../../../src/calls/brain/call-brain-plan";
import { checkSentence, splitSentences } from "../../../src/calls/brain/call-brain-speech";
import { buildDayPlan } from "../../../src/planning/day-plan";
import { exampleCallDay } from "./call-brain-fixture";
import { fakeNode } from "../../tasks/fake-task-tree";
import { instant, studentDay } from "../../planning/student-day";
import { taskRow } from "../../tasks/task-tree-api";

it("そのままの案で間に合うときも、先送りで生じる不足と元の開始を検査して返す", async () => {
  const { projection } = await exampleCallDay();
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
  const { projection } = await exampleCallDay();
  const plan = checkedPlan(projection);
  for (const line of ["あとで", "朝", "明日か明後日", "9時と10時", "10分後か15分後", "25時", "10:045", "10時12", "明日8",
    "今夜", "午後2時半までに", "15分後じゃなくて", "明日の朝", "12時ごろ", "1時間15分後"]) {
    expect(trialPlan(plan, "t1", "postpone", line).outcome).toBe("unknown");
  }
  const trial = trialPlan(plan, "t1", "postpone", "15分後");
  assert(trial.outcome === "fits");
  expect(trial.candidate.speech).toMatch(/9時15分.*20分/u);
  expect(trialPlan(plan, "t1", "postpone", "1時間後").outcome).toBe("short");
});

it("0時半でも寝るまでは計画日を今日とし、明日と見送りは起きてからの同じ枠を指す", async () => {
  const { task } = await exampleCallDay();
  const context = studentDay("09:00", "usual");
  const { callProjection } = await buildDayPlan({
    ...context, now: "2026-12-08T00:30:00+09:00",
    events: [{ title: "", start: "2026-12-08T00:30:00+09:00", end: "2026-12-08T03:00:00+09:00" }],
    profile: { ...context.profile, bedtime_minutes: 27 * 60 },
    tasks: [{ ...task, due_at: "2026-12-09T18:00:00+09:00" }],
    future: { through: "2026-12-09", calendarChecked: true, busy: [] },
  }, "call");
  assert(callProjection);
  const plan = checkedPlan(callProjection);
  expect(plan.engine.date).toBe("2026-12-07");
  expect(when(Date.parse("2026-12-08T01:00:00+09:00"), plan.engine)).toBe("今日1時");
  const replies = ["今日はやめる", "明日に回したい", "明日8時30分から始めたい"].map(text => {
    const trial = trialPlan(plan, "t1", "postpone", text);
    assert(trial.outcome === "fits");
    return trial.candidate;
  });
  expect(replies.map(c => c.speech.split("「")[0])).toEqual(Array<string>(3).fill("起きてからの8時30分から"));
  for (const candidate of replies) expect(candidate.effect).toMatchObject({ startAt: "2026-12-07T23:30:00.000Z" });
  expect(when(Date.parse("2026-12-08T08:30:00+09:00"), plan.engine)).toBe("起きてからの8時30分");
  expect(summarizeCall({ kind: "evening", projection: callProjection, events: [] })).toContain("起きてから");
});

it("不足がある予定は断言せず、全期間で不足がなくなる締切変更だけを仮定の形で示す", async () => {
  const { projection } = await exampleCallDay();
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

it.each([4, 9, 14])("締切に足りない%d件の末尾でも、対象の検査済みの案を落とさない", async count => {
  const { projection } = await exampleCallDay();
  const original = projection.engine.tasks[0];
  assert(original);
  const tasks = Array.from({ length: count }, (_, index) => ({
    ...original, id: "t" + String(index), dueAt: Date.parse(instant("09:05")),
    actions: original.actions.map(action => ({ ...action, id: "a" + String(index) })),
  }));
  const target = tasks.at(-1);
  assert(target);
  const engine = { ...projection.engine, tasks };
  const schedule = projectSchedule(engine);
  expect(verifyDecision(engine, schedule)).toEqual([]);
  const options = schedule.decision.alternatives.filter(a => a.resolves && !a.shortageAfter);
  expect(options.findIndex(a => a.taskId === target.id)).toBe(count - 1);
  const plan = checkedPlan({ engine, ...schedule }, { taskId: target.id });
  expect(plan.candidates.map(c => [c.taskId, c.kind])).toEqual([[target.id, "deadline"]]);
});

it.each([["12:00", "1日延ばして明日の12時", "2026-12-08"], ["23:59", "2日延ばして12月9日", "2026-12-09"]] as const)(
  "締切の案は年を省き、日だけの締切には時刻を付けない %s", async (due, spoken, date) => {
    const { projection } = await exampleCallDay();
    const engine = { ...projection.engine,
      days: projection.engine.days.map((day, i) => i === 0 ? { ...day, free: [], freeMinutes: 0 } : day),
      tasks: projection.engine.tasks.map(t => ({ ...t, dueAt: Date.parse(instant(due)) })),
    };
    const plan = checkedPlan({ engine, ...projectSchedule(engine) });
    const candidate = plan.candidates.find(c => c.kind === "deadline");
    assert(candidate);
    expect(candidate.speech).toBe("「図を選ぶ」の締切を" + spoken + "にできれば、収まる見込みやよ。");
    expect(candidate.effect).toMatchObject({ dueAt: new Date(date + "T" + due + ":00+09:00").toISOString() });
  });

it("終了時刻を越しただけでは完了とせず、配置を重複なく数えて明日以降の順を伝える", async () => {
  const { projection, node, task, events } = await exampleCallDay();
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
  const { projection, events } = await exampleCallDay();
  const input = { kind: "checkin", shortCallKind: "before_event", projection, events } as const;
  const summary = summarizeCall(input);
  expect(summary).toMatch(/10時.*予定.*図を選ぶ/u);
  expect(summary).not.toContain("非公開の用件");
  expect(summarizeCall({ ...input, events: [{ start: instant("09:05") }] })).not.toContain("図を選ぶ");
  expect(summarizeCall({ ...input, events: [] })).toContain("未確認");
});

it("検査を通らない配置や危険な題名を読み上げず、候補 ID を作らない", async () => {
  const { projection, events } = await exampleCallDay();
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

it.each(["１９時半だよ。", "五月五日。", "水曜にしよう！", "明後日なら。", "ごごさんじ。", "よじはん。", "あとじゅっぷん。", "Monday at noon.", "②で。",
  "月ようび。", "きん曜。", "らいしゅう。", "アサッテ。", "あとじゅうご分。", "いち時。", "に\u200bじ。", "thirty."])(
  "未検査の日時と数を除く %s", value => {
    expect(checkSentence(value).code).toBe("number");
    expect(checkSentence(value).text).not.toBe(value);
  });

it.each(["寝不足が原因です。", "水を飲めば治るよ。", "風邪です。", "運動したら必ず改善します。"])(
  "健康を断定する発言を除く %s", value => { expect(checkSentence(value).code).toBe("health"); });

it.each(["間に合うよ。", "締切を動かそう。", "原稿から始めよう。", "予定を変更したよ。", "いいよ。", "その案で決まり！", "うまくいくよ。", "進もう。"])(
  "道具を通さない提案や実行の断言を防ぐ %s", value => { expect(checkSentence(value).code).toBe("unchecked"); });

it("作業が締切までの全時間より長ければ、冒頭も試算も残り時間と作業時間を別々に伝える", async () => {
  const { context, task, node } = await exampleCallDay();
  task.due_at = instant("09:40");
  node.minutes = 50;
  const plan = await buildDayPlan({ ...studentDay("09:00", "usual"), events: [], tasks: [task],
    questions: { pending: [], answered: new Map(), previous: new Map([[task.id, { outlook: "tight" }]]) } }, "call");
  assert(plan.callProjection);
  const expected = "締切まであと40分で、作業は50分かかる見込みやよ。";
  const opening = summarizeCall({ kind: "checkin", shortCallKind: "at_risk", projection: plan.callProjection, events: [] });
  const trial = trialPlan(checkedPlan(plan.callProjection), "t1", "postpone", "15分後");
  assert(trial.outcome === "short");
  const variables = buildCallVariables({ ...context, plan });
  for (const line of [opening, trial.reason, variables.opening_line]) {
    expect(line).toContain(expected);
    expect(line).not.toContain("50分足り");
  }
});

it.each([
  ["home", "自宅"], ["work", "学校・職場"], ["away", "出先"], ["other", "その他の場所"],
] as const)("成立する場所の案では区分 %s と移動した枠だけを話す", async (kind, label) => {
  const task = taskRow({ due_at: "2026-12-08T20:00:00+09:00", load: "normal" });
  fakeNode(task, "草稿を整える", { minutes: 80, minutes_source: "stated", demand_cognitive: 2, splittable: true });
  const tomorrow = Date.parse("2026-12-08T00:00:00+09:00");
  const time = (minutes: number) => new Date(tomorrow + minutes * 60_000).toISOString();
  const busy = (start: number, end: number) => ({ start: time(start), end: time(end), noTaskOnly: true, title: "予定" });
  const name = "非公開の場所";
  const { callProjection } = await buildDayPlan({
    ...studentDay("09:00", "usual"), capacity: { version: 1 }, events: [], sleep: [], tasks: [task],
    places: [
      { start: instant("08:00"), end: instant("16:00"), kind: kind === "home" ? "work" : "home" },
      { start: instant("17:00"), end: instant("18:00"), kind, name },
    ],
    placePreferences: [{ created_at: instant("09:00"), context: { place: kind, name, load: "any", stance: "suits" } }],
    future: { through: "2026-12-08", busy: [
      busy(240, 540), busy(550, 600), ...Array.from({ length: 15 }, (_, i) => busy(605 + i * 10, 610 + i * 10)), busy(755, 1440),
    ] },
  }, "call");
  assert(callProjection);
  const option = checkedPlan(callProjection).candidates.find(c => c.kind === "place");
  assert(option);
  expect(option.speech).toContain(label + "でやると、今日にあと10分");
  expect(option.speech).toContain("今日17時から「草稿を整える」を10分");
  expect(option.speech).not.toContain(name);
  expect(option.effect).toBeUndefined();
});

it.each(["非公開の名前", "unknown", "constructor", ""])("区分にない移動先を読み上げない %s", kind => {
  expect(placeChange(kind, 30)).toBe("作業場所を変えて、今日にあと30分取れたら、");
});
