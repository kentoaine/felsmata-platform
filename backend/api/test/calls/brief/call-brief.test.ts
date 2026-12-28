import { assert, expect, it } from "vitest";
import { buildCallBrief, serializeBrief, type BriefInput, type BriefTask, type CallPurpose } from "../../../src/calls/brief/call-brief";
import { buildDayPlan } from "../../../src/planning/day-plan";
import { instant, studentDay } from "../../planning/student-day";
import { taskRow } from "../../tasks/task-tree-api";
import { fakeNode } from "../../tasks/fake-task-tree";

async function scene(clock = "09:00", due = "2026-12-08T19:00:00+09:00", size = { minutes: 20, splittable: false }) {
  const task = taskRow({ title: "案内状", load: "light", due_at: due });
  const action = fakeNode(task, "宛名を整える", { ...size, minutes_source: "stated" });
  const event = { start: instant("11:00"), end: instant("12:00"), title: "" };
  const plan = await buildDayPlan({
    ...studentDay(clock, "usual"), events: [event], tasks: [task],
    future: { through: "2026-12-09", calendarChecked: true, busy: [] },
  }, "call");
  assert(plan.callProjection);
  const work: BriefTask = {
    ref: "t1", id: task.id, title: task.title, status: "open", project: "展示会", goal: "案内を発送する", dueAt: due,
    actions: [{ id: action.id, title: action.title, parent: "発送準備" }],
  };
  const candidate: BriefTask = {
    id: crypto.randomUUID(), ref: "t2", title: "掲示物", project: "学園祭", status: "inbox", actions: [],
  };
  const input: BriefInput = {
    kind: "manual", supportsTaskDecisions: true, tasks: [work], projection: plan.callProjection,
    now: Date.parse(instant(clock)), timeZone: "Asia/Tokyo",
    events: [{ start: Date.parse(event.start), end: Date.parse(event.end) }], background: [],
  };
  return { work, candidate, input, plan, projection: plan.callProjection };
}

const cases: [CallPurpose, BriefInput["kind"], BriefInput["short"], string, RegExp][] = [
  ["intake", "intake", undefined, "09:00", /候補.*掲示物/u],
  ["morning_plan", "morning", undefined, "09:00", /件.*カレンダー/u],
  ["open", "manual", undefined, "09:00", /^「宛名を整える」、今から20分でどう？$/u],
  ["evening_review", "evening", undefined, "22:30", /残っとる.*1件/u],
  ["start_support", "nudge", "action", "09:00", /^「宛名を整える」、手つけられそう？$/u],
  ["before_event", "checkin", "before_event", "09:00", /11時.*予定.*宛名を整える/u],
  ["after_event", "checkin", undefined, "12:05", /12時.*延びとる/u],
  ["deadline_risk", "checkin", "at_risk", "09:00", /締切まであと10分.*20分/u],
];

it.each(cases)("%s はひとつの事実と問いで始め、確認する点と終わり方を指定する", async (purpose, kind, short, clock, fact) => {
  const { input, candidate } = await scene(clock, purpose === "deadline_risk" ? instant("09:10") : undefined);
  if (purpose === "intake") input.tasks.push(candidate);
  const source = { ...input, kind, short };
  const original = structuredClone(source);
  const brief = buildCallBrief(source);
  expect(brief.purpose).toBe(purpose);
  expect(brief.opening).toMatch(fact);
  expect(brief.opening).toMatch(/^[^？?]+？$/u);
  expect(brief.opening).not.toMatch(/聞いとるよ|どしたん|話せるとこ/u);
  expect(brief.steps.length).toBeLessThanOrEqual(4);
  expect(brief.unknowns).toContain(brief.steps[0]?.ask);
  expect(brief.doneWhen).not.toBe("");
  expect(buildCallBrief(source)).toEqual(brief);
  expect(source).toEqual(original);
});

it("締切に間に合わないときは二択を聞き、選べない人には範囲を作らず期限の相談を一歩として出す", async () => {
  const { input } = await scene("09:00", instant("09:10"));
  const { steps } = buildCallBrief({ ...input, kind: "checkin", short: "at_risk" });
  expect(steps.map(step => step.ask)).toEqual(["範囲を絞るか、期限を相談するか、どっちがええ？", "期限の相談を一言だけ送っとく？"]);
  expect(steps[1]?.say).toBe("選べないときは範囲を作らず、期限の相談を一歩として出す。");
});

it("締切のない作業と締切の近い候補だけを確かめ、既知のゴールや締切、内部 ID は質問にしない", async () => {
  const { input, work, candidate } = await scene();
  candidate.dueAt = instant("17:00");
  const undated = { ...work, id: crypto.randomUUID(), ref: "t3", title: "返送", dueAt: undefined };
  input.tasks.push(candidate, undated);
  const brief = buildCallBrief(input);
  expect(brief.opening).toContain("掲示物");
  expect(brief.unknowns).toEqual(expect.arrayContaining([expect.stringMatching(/返送.*締切/u), expect.stringMatching(/掲示物.*締切/u)]));
  expect(brief.unknowns.join(" ")).not.toMatch(/案内状.*締切|案内を発送|12月8日/u);
  expect(brief.background.join(" ")).toMatch(/展示会.*案内状.*12月8日.*案内を発送.*発送準備/u);
  const serialized = serializeBrief(brief, input.tasks);
  expect(serialized).not.toContain(work.id);
  expect(serialized).not.toContain(candidate.id);
  expect(serialized).toContain('"task":"t1"');
  expect(brief.offers[0]).toMatchObject({ taskId: work.id, actionId: work.actions[0]?.id, minutes: 20, source: "brief" });
});

it("候補の確認では担当と締切を残し、候補ごとの終わりの形や既存の作業を質問にしない", async () => {
  const { input, work, candidate } = await scene();
  work.dueAt = undefined;
  candidate.dueAt = instant("17:00");
  const second = { ...candidate, ref: "t3", id: crypto.randomUUID(), title: "会場の予約", dueAt: undefined };
  const brief = buildCallBrief({ ...input, kind: "intake", tasks: [work, candidate, second] });
  expect(brief.unknowns.join(" ")).not.toMatch(/案内状|終わりの形|引っかかり/u);
  for (const task of [candidate, second]) {
    const questions = brief.unknowns.filter(question => question.includes(task.title));
    expect(questions.filter(q => q.includes("用件"))).toHaveLength(1);
    expect(questions.filter(q => q.includes("締切"))).toHaveLength(1);
  }
  expect(brief.unknowns).toContain("今日か明日が締切で、まだ入っとらんもんはある？");
  expect(brief.steps.map(step => step.ask)).toEqual([
    "「学園祭」の「掲示物」は自分の用件で合うとる？", "「学園祭」の「会場の予約」は自分の用件で合うとる？", "今日か明日が締切で、まだ入っとらんもんはある？",
  ]);
});

function candidates(base: BriefTask, dues: (string | undefined)[]) {
  return dues.map((dueAt, i): BriefTask => ({ ...base, id: crypto.randomUUID(), ref: "t" + String(i + 2), title: "候補" + String(i + 1), dueAt }));
}

it("候補が多いときは今日か明日が締切の2件までを確かめ、残りは件数だけ伝える", async () => {
  const { input, candidate } = await scene();
  const inbox = candidates(candidate, ["2026-12-08T12:00:00+09:00", undefined, instant("17:00"), "2026-12-08T10:00:00+09:00", "2026-12-12T10:00:00+09:00"]);
  const brief = buildCallBrief({ ...input, kind: "intake", tasks: inbox });
  expect(brief.opening).toBe("候補が5件、締切が近いのは2件やよ。「学園祭」の「候補3」は自分の用件で合うとる？");
  expect(brief.steps.map(step => step.ask)).toEqual([
    "「学園祭」の「候補3」は自分の用件で合うとる？", "「学園祭」の「候補4」は自分の用件で合うとる？", "今日か明日が締切で、まだ入っとらんもんはある？", undefined,
  ]);
  expect(brief.steps.at(-1)?.say).toBe("残りの3件は、電話のあと確認画面で仕分けられるよ。");
  expect(brief.unknowns.join(" ")).not.toMatch(/候補[125]/u);
  expect(brief.background.join(" ")).toMatch(/候補1.*候補2.*候補5/u);
  expect(brief.doneWhen).toMatch(/steps の候補.*切り上げたら、引き受けた候補と締切を一言で復唱して終える。.*確認画面/u);
});

it("締切の近い候補が分からないときは、一件ずつ読み上げず一問で絞る", async () => {
  const { input, candidate } = await scene();
  const brief = buildCallBrief({ ...input, kind: "intake", tasks: candidates(candidate, [undefined, undefined, "2026-12-12T10:00:00+09:00"]) });
  expect(brief.opening).toBe("1件のプロジェクトから、候補が3件あるよ。この中に、今日か明日が締切のもんはある？");
  expect(brief.unknowns).toEqual(["この中に、今日か明日が締切のもんはある？", "それは自分の用件で合うとる？"]);
  expect(brief.steps.at(-1)?.say).toBe("残りは、電話のあと確認画面で仕分けられるよ。");
  expect(brief.steps[1]?.say).toMatch(/2件まで確かめる。.*範囲を絞ったら、その範囲をまとめて一度聞く。.*締切は聞き直さない/u);
  const dated = buildCallBrief({ ...input, kind: "intake", tasks: candidates(candidate, Array.from({ length: 3 }, () => "2026-12-12T10:00:00+09:00")) });
  expect(dated.unknowns).toEqual(["今日か明日が締切で、まだ入っとらんもんはある？"]);
});

it("朝と本人発信では、締切が今日か明日の候補だけを聞く", async () => {
  const { input, work, candidate } = await scene();
  for (const kind of ["morning", "manual"] as const) {
    const later = buildCallBrief({ ...input, kind, tasks: [work, candidate, { ...candidate, id: crypto.randomUUID(), ref: "t3", dueAt: "2026-12-12T10:00:00+09:00" }] });
    expect([later.opening, ...later.unknowns].join(" ")).not.toMatch(/掲示物.*(?:用件|締切)/u);
    expect(later.background.join(" ")).toContain("掲示物");
    const near = buildCallBrief({ ...input, kind, tasks: [work, { ...candidate, dueAt: "2026-12-08T10:00:00+09:00" }] });
    expect(near.unknowns).toContain("「学園祭」の「掲示物」は自分の用件で合うとる？");
  }
  const morning = buildCallBrief({ ...input, kind: "morning", tasks: [work, candidate] });
  expect(morning.opening).toBe("抱えとる作業は1件、未確認の候補が1件あるよ。カレンダーに載っとらん予定、ある？");
});

it("声かけは責めずに始め、理由ではなく今やるか別の時間に回すかを聞く", async () => {
  const ask = async (minutes: number, splittable: boolean) => {
    const { input, work } = await scene("09:00", undefined, { minutes, splittable });
    return buildCallBrief({ ...input, kind: "nudge", short: "action", focus: work.id }).steps;
  };
  const steps = await ask(20, false);
  expect(steps.map(step => step.ask)).toEqual([
    "「宛名を整える」、手つけられそう？", "今から20分やるか、別の時間に回すか、どっちがええ？", "これでいけそう？",
  ]);
  expect(steps[1]?.say).toMatch(/理由を聞かず.*一度聞く/u);
  expect(steps[2]?.say).toMatch(/選ばない返事なら聞き直さず短い方を find_times.*残りはあとで置き直す/u);
  expect((await ask(60, true))[1]?.ask).toBe("今から15分だけやるか、別の時間に回すか、どっちがええ？");
  expect((await ask(60, false))[1]?.ask).toBe("今から始めるか、別の時間に回すか、どっちがええ？");
  expect(JSON.stringify(steps)).not.toMatch(/予定やったね|もう始めとる|どれが近い|引っかかり/u);
});

it("案は作業と開始と分数だけ。夜は締切までの見通しを同じ文で伝え、決まり文句の締めを置かない", async () => {
  const { input, work } = await scene("18:00");
  const brief = buildCallBrief({ ...input, kind: "evening" });
  const proposal = brief.steps.find(step => step.ask === "この時間でどう？");
  expect(proposal?.say).toMatch(/^「宛名を整える」、明日\d+時(?:\d+分)?から20分なら締切までに収まる見込みやよ。$/u);
  expect(JSON.stringify(brief.steps)).not.toMatch(/確認画面|展示会|自宅/u);
  expect(buildCallBrief({ ...input, tasks: [work] }).steps).toEqual([{ say: "", ask: "「宛名を整える」、今から20分でどう？" }]);
});

it("着手、締切の不足、従来の一問を扱うときは、別の候補や作業の問いを足さない", async () => {
  const { input, work, candidate } = await scene("09:00", instant("09:05"));
  input.tasks.push(candidate, { ...work, id: crypto.randomUUID(), ref: "t3", title: "別作業", actions: [], dueAt: undefined, goal: undefined });
  const risk = buildCallBrief(input);
  expect(risk.unknowns).toEqual(["範囲を絞るか、期限を相談するか、どっちがええ？"]);
  work.plannedAt = instant("08:30");
  const late = buildCallBrief(input);
  expect(late.unknowns).toContain("「宛名を整える」、手つけられそう？");
  expect(late.unknowns.join(" ")).not.toMatch(/掲示物|別作業|締切|終わりの形/u);
  const single = buildCallBrief({ ...input, singleQuestion: "この時間は空けとく？" });
  expect(single.unknowns).toEqual(["この時間は空けとく？"]);
});

it("予定を提案するとき、他の見送り中の作業や、断る前の理由を尋ねない", async () => {
  const { input, work } = await scene();
  input.tasks.push({ ...work, ref: "t2", id: crypto.randomUUID(), title: "別作業", paused: true, dueAt: undefined, goal: undefined, actions: [] });
  const brief = buildCallBrief(input);
  expect(brief.unknowns).toContain("「宛名を整える」、今から20分でどう？");
  expect(brief.unknowns.join(" ")).not.toMatch(/別作業|どれが近い|引っかかり|各案への同意/u);
  expect(brief.unknowns.join(" ")).toMatch(/断られたときだけ、短くしてやるか別の時間に回すか/u);
});

it("確認済みの夜や解決した声かけには、用件に関係ない締めの問いを足さない", async () => {
  const { input, work, candidate } = await scene("18:00");
  work.progressNote = "発送準備まで完了";
  const night = buildCallBrief({ ...input, kind: "evening", projection: undefined, tasks: [work, candidate] });
  const resolved = buildCallBrief({ ...input, kind: "nudge", inactive: "resolved" });
  for (const brief of [night, resolved]) {
    expect(brief.unknowns).toEqual([]);
    expect(brief.steps.every(step => !step.ask)).toBe(true);
  }
});

it("予定の前後に動かす作業がなければ、準備や延長を尋ねない", async () => {
  const { input } = await scene();
  const before = buildCallBrief({ ...input, kind: "checkin", short: "before_event", tasks: [] });
  const after = buildCallBrief({ ...input, kind: "checkin", now: Date.parse(instant("12:05")), tasks: [] });
  for (const brief of [before, after]) {
    expect(brief.unknowns).toEqual([]);
    expect(brief.opening).not.toContain("？");
  }
});

it("本人発信は過ぎた開始、締切の不足、候補の順。着手済みなら聞き直さない", async () => {
  const { work, candidate, input } = await scene("09:00", instant("09:05"));
  candidate.dueAt = instant("17:00");
  input.tasks.push(candidate);
  work.plannedAt = instant("08:30");
  expect(buildCallBrief(input).opening).toBe("「宛名を整える」、手つけられそう？");
  work.plannedAt = undefined;
  expect(buildCallBrief(input).opening).toContain("締切まであと5分");
  work.started = true;
  expect(buildCallBrief(input).opening).toContain("掲示物");
  expect(buildCallBrief(input).offers).toEqual([]);
});

it("午前4時までは前夜の合意が有効で、計画日を過ぎたら声かけでも時刻を持ち越さない", async () => {
  const { input, work } = await scene();
  work.plannedAt = "2026-12-06T14:00:00Z";
  const night = buildCallBrief({ ...input, projection: undefined, now: Date.parse(instant("03:59")) });
  expect(night.opening).toBe("「宛名を整える」、手つけられそう？");
  const day = buildCallBrief({ ...input, projection: undefined, now: Date.parse(instant("04:00")) });
  expect(day.opening).not.toContain("手つけられそう");
  const nudge = buildCallBrief({ ...input, kind: "nudge", short: "action", focus: work.id });
  expect(nudge.opening).toContain("宛名を整える");
  expect(nudge.opening).not.toContain("23時");
});

it("夜は今夜の空きがあっても明日以降に置き直し、各日の寝る準備までに収める", async () => {
  const { input, projection } = await scene("18:00");
  assert(projection.decision.blocks.length);
  const brief = buildCallBrief({ ...input, kind: "evening" });
  expect(brief.offers).toHaveLength(1);
  expect(brief.offers[0]?.spoken).toMatch(/^明日/u);
  for (const offer of brief.offers) {
    const start = Date.parse(offer.startAt);
    expect(projection.engine.days.slice(1).some(d => start >= d.dayStart && start + offer.minutes * 60_000 <= d.windDown)).toBe(true);
  }
  projection.engine.calendarChecked = false;
  expect(buildCallBrief({ ...input, kind: "evening" }).offers).toEqual([]);
});

it("夜は初回の対話で進み具合が分かった作業も、漠然とした進捗も聞き直さない", async () => {
  const { input, work } = await scene("18:00");
  const action = work.actions[0];
  assert(action);
  work.progressNote = "宛名の整理まで完了";
  const history = [{ task_id: work.id, step_id: action.id, outcome: "pending" as const, done_at: null }];
  const brief = buildCallBrief({ ...input, kind: "evening", projection: undefined, history });
  expect(brief.background.join(" ")).toContain(work.progressNote);
  expect([brief.opening, ...brief.unknowns].join(" ")).not.toContain("進んだ");
  action.progress = 75;
  const latest = buildCallBrief({ ...input, kind: "evening", projection: undefined, history });
  expect(latest.background.join(" ")).toContain("記録75%");
  expect(latest.background.join(" ")).not.toContain(work.progressNote);
  expect(latest.unknowns.join(" ")).not.toContain("進んだ");
});

it("夜は記録がないだけで進み具合を聞かず、分割や取り下げは件数に足さない", async () => {
  const { input, work } = await scene("18:00");
  const recorded = work.actions[0];
  assert(recorded);
  recorded.progress = 50;
  const unknown = { id: crypto.randomUUID(), title: "案内を印刷する" };
  work.actions.push(unknown);
  const history = [recorded, unknown, unknown].map(a => ({
    task_id: work.id, step_id: a.id, outcome: "pending" as const, done_at: null,
  }));
  const brief = buildCallBrief({ ...input, kind: "evening", history: [
    ...history, { task_id: work.id, step_id: crypto.randomUUID(), outcome: "dropped", done_at: null },
  ] });
  expect(brief.opening).toContain("予定2件");
  expect([brief.opening, ...brief.unknowns].join(" ")).not.toMatch(/進んだ|遅れ/u);
  expect(brief.unknowns.join(" ")).not.toContain(recorded.title);
  expect(brief.background.join(" ")).toContain("記録50%");
});

it("予定の延長は開始の遅い予定ではなく、最後に終わった一件だけを確かめる", async () => {
  const { input } = await scene("12:05");
  const events = [...input.events, { start: Date.parse(instant("11:20")), end: Date.parse(instant("11:45")), title: "設営" }];
  const brief = buildCallBrief({ ...input, events, kind: "checkin" });
  expect(brief.opening).toBe("ひとつ前の予定は12時までやったね。まだ延びとる？");
});

it("検査に落ちた配置、見送り中の作業、予定の無い日の架空の用件を口にしない", async () => {
  const { input, work, projection } = await scene();
  work.paused = true;
  expect(buildCallBrief(input).offers).toEqual([]);
  work.paused = false;
  const block = projection.decision.blocks[0];
  assert(block);
  block.end = Date.parse(instant("23:59"));
  expect(buildCallBrief(input).offers).toEqual([]);
  for (const [, kind, short] of cases) {
    const empty = buildCallBrief({ ...input, tasks: [], events: [], projection: undefined, kind, short });
    if (kind === "evening" || empty.purpose === "after_event") {
      expect(empty.opening).toMatch(/\d/u);
      expect(empty.opening).not.toContain("？");
      expect(empty.unknowns).toEqual([]);
    } else expect(empty.opening).toMatch(/\d.*？$/u);
    expect(empty.opening).not.toMatch(/案内|宛名|聞いとる/u);
  }
});
