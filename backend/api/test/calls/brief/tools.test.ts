import { assert, expect, it } from "vitest";
import { buildDayPlan } from "../../../src/planning/day-plan";
import type { BriefTask } from "../../../src/calls/brief/call-brief";
import { checkChange, detail, findTimes, toolMaterial, toolRequest, withCalendar } from "../../../src/calls/brief/tools";
import { instant, studentDay } from "../../planning/student-day";
import { fakeNode } from "../../tasks/fake-task-tree";
import { taskRow } from "../../tasks/task-tree-api";

const nextDay = "2026-12-08T21:00:00+09:00";
const date = (value: string) => Date.parse(instant(value));
const signal = new AbortController().signal;

async function scenario(options: {
  evening?: boolean; due?: string | null; minutes?: number; split?: boolean; checked?: boolean; empty?: boolean;
} = {}) {
  const due = options.due === undefined ? nextDay : options.due;
  const work = taskRow({ title: "原稿", due_at: due, load: "light" });
  const action = options.empty ? undefined : fakeNode(work, "冒頭を書く", {
    minutes: options.minutes ?? 20, minutes_source: "stated", splittable: options.split ?? false,
  });
  const subject: BriefTask = {
    ref: "t1", title: work.title, id: work.id, project: "文集", goal: "文集を発行する", status: "open",
    dueAt: due ?? undefined, needsOutline: !action,
    actions: action ? [{ id: action.id, title: action.title, parent: "下書き", doneWhen: "冒頭が一段落",
      preparation: "取材の要点を整理済み", progress: 25 }] : [],
  };
  const input = {
    ...studentDay("09:00", "usual"), tasks: [work], events: [],
    future: { through: "2026-12-09", calendarChecked: options.checked ?? true, busy: [] },
  };
  const projection = (await buildDayPlan(input, "call")).callProjection;
  const material = toolMaterial({
    kind: options.evening ? "evening" : "manual", now: Date.parse(input.now), timeZone: input.timeZone,
    supportsTaskDecisions: true, projection, tasks: [subject], events: [], background: ["端末だけの補足"],
  });
  const engine = material.engine;
  assert(engine);
  const find = (args: object = {}) => {
    const request = toolRequest.parse({ name: "find_times", task: subject.ref, ...args });
    assert(request.name === "find_times");
    return findTimes(material, withCalendar(engine, 0, request.busy), subject, request, request.busy, signal);
  };
  const check = (args: object) => {
    const request = toolRequest.parse({ name: "check_change", task: subject.ref, ...args });
    assert(request.name === "check_change");
    return checkChange(withCalendar(engine, 0, request.busy), subject, request);
  };
  return { action, engine, subject, material, find, check };
}

it("本人が口にした時間帯を差し引き、希望する午後に三案まで。繰り返しても計画を書き換えない", async () => {
  const { find, material, subject, action } = await scenario();
  const original = structuredClone(material);
  const busy = [{ start: instant("12:00"), end: instant("17:00") }];
  const request = { day: "today", period: "afternoon", busy };
  const found = find(request);
  expect(found.length).toBeGreaterThan(0);
  expect(found.length).toBeLessThanOrEqual(3);
  expect(new Set(found.map(o => o.id)).size).toBe(found.length);
  for (const o of found) {
    expect(o).toMatchObject({ taskId: subject.id, actionId: action?.id, source: "tool", minutes: 20 });
    expect(Date.parse(o.startAt)).toBeGreaterThanOrEqual(date("17:00"));
    expect(Date.parse(o.startAt) + o.minutes * 60_000).toBeLessThanOrEqual(date("18:00"));
    expect(o.spoken).toContain("12時からの予定のあと");
  }
  expect(find(request)).toEqual(found);
  expect(material).toEqual(original);
  expect(JSON.stringify(material)).not.toContain("端末だけの補足");
});

it("朝、夜、開始希望、明日、予定の前の範囲を越えない", async () => {
  const { find, material } = await scenario();
  const morning = find({ period: "morning", after: instant("10:00") });
  expect(morning).toHaveLength(3);
  expect(morning.every(o => Date.parse(o.startAt) >= date("10:00") && Date.parse(o.startAt) < date("12:00"))).toBe(true);
  const night = find({ period: "evening" });
  expect(night.length).toBeGreaterThan(0);
  expect(night.every(o => Date.parse(o.startAt) >= date("18:00"))).toBe(true);
  expect(find({ day: "tomorrow" })[0]?.spoken).toMatch(/^明日/u);
  material.before = date("09:15");
  expect(find()).toEqual([]);
});

it("明日が未確認なら提案せず、夜の通話なら今夜の空きも使わない", async () => {
  const unchecked = await scenario({ checked: false });
  expect(unchecked.find({ day: "tomorrow" })).toEqual([]);
  const evening = await scenario({ evening: true });
  expect(evening.find()).toEqual([]);
  expect(evening.find({ day: "tomorrow" })[0]?.spoken).toMatch(/^明日/u);
});

it.each([5, 10, 14, 15, 25])("%i分の行動は小さい一歩を求めても元の分数で提案する", async minutes => {
  const { find, action, material } = await scenario({ minutes });
  const offers = find({ smallStep: true });
  expect(offers[0]).toMatchObject({ actionId: action?.id, minutes, spoken: "9時から" + String(minutes) + "分" });
  expect(offers.every(offer => offer.minutes === minutes)).toBe(true);
  material.before = date("09:00") + (minutes - 1) * 60_000;
  expect(find({ smallStep: true })).toEqual([]);
});

it("分けられる作業だけを小さく切り、元の作業の分数を保つ", async () => {
  const { engine, find } = await scenario({ minutes: 60, split: true });
  expect(find({ smallStep: true })[0]?.minutes).toBe(15);
  expect(engine.tasks[0]?.actions[0]?.minutes).toBe(60);
  const whole = await scenario({ minutes: 60 });
  expect(whole.find({ smallStep: true })).toEqual([]);
  expect(whole.find()[0]?.minutes).toBe(60);
});

it("手順のない作業は最初の一歩だけを検査し、実在しない行動 ID を返さない", async () => {
  const { find, subject } = await scenario({ empty: true });
  expect(find()).toEqual([]);
  const first = find({ smallStep: true })[0];
  expect(first).toMatchObject({ taskId: subject.id, title: subject.title, minutes: 20 });
  expect(first).not.toHaveProperty("actionId");
  subject.status = "inbox";
  expect(find({ smallStep: true })).toEqual([]);
});

it("すでに合意した別の作業の枠に割り込まない", async () => {
  const { find, engine } = await scenario();
  const original = engine.tasks[0]?.actions[0];
  assert(original);
  const id = crypto.randomUUID(), actionId = crypto.randomUUID();
  engine.tasks.push({ id, dueAt: null, actions: [{ ...original, taskId: id, id: actionId, title: "封をする" }] });
  engine.agreed.push({ actionId, start: date("09:00"), minutes: 20 });
  const found = find();
  expect(found.length).toBeGreaterThan(0);
  expect(found.every(o => Date.parse(o.startAt) >= date("09:20"))).toBe(true);
});

it("今日止める場合と希望の時刻まで先送りする場合の締切の見通しを区別する", async () => {
  const { check } = await scenario({ due: instant("15:00") });
  expect(check({ change: "postpone", until: instant("10:00") })).toMatchObject({ fits: true, shortageMinutes: 0 });
  expect(check({ change: "stop_today" })).toMatchObject({ outlook: "short", fits: false, remainingMinutes: 20 });
  expect(check({ change: "postpone", until: instant("08:30") })).toEqual({ outlook: "unknown", fits: null });
  const later = await scenario();
  expect(later.check({ change: "stop_today" })).toMatchObject({ fits: true, shortageMinutes: 0 });
  expect(later.check({ change: "postpone", until: "2026-12-08T20:55:00+09:00" })).toMatchObject({ fits: false });
  const undated = await scenario({ due: null });
  expect(undated.check({ change: "stop_today" })).toEqual({ outlook: "unknown", fits: null });
});

it("古い端末が予定を確認した印を省いたら、明日以降の空きを前提に間に合うとは言わない", async () => {
  const later = await scenario();
  later.engine.calendarChecked = undefined;
  expect(later.check({ change: "stop_today" })).toEqual({ outlook: "unknown", fits: null });
  const today = await scenario({ due: instant("15:00") });
  today.engine.calendarChecked = undefined;
  expect(today.check({ change: "stop_today" })).toMatchObject({ fits: false, outlook: "short" });
});

it("作業の資料は ID を除き、下準備、締切と終わりの形を返す", async () => {
  const { subject, action } = await scenario();
  const result = detail(subject);
  expect(result).toMatchObject({ project: "文集", title: "原稿", goal: "文集を発行する", dueAt: nextDay, actions: [{
    title: "冒頭を書く", parent: "下書き", doneWhen: "冒頭が一段落", preparation: "取材の要点を整理済み", progress: 25,
  }] });
  assert(action);
  expect(JSON.stringify(result)).not.toContain(action.id);
  expect(JSON.stringify(result)).not.toContain(subject.id);
});

it.each([
  { name: "task_detail", task: crypto.randomUUID() },
  { name: "task_detail", task: "t1", userId: "guest" },
  { name: "check_change", task: "t1", change: "postpone" },
  { name: "check_change", task: "t1", change: "stop_today", until: instant("18:00") },
  { name: "find_times", task: "t1", busy: [{ start: instant("13:00"), end: instant("12:00") }] },
  { name: "find_times", task: "t1", busy: [{ start: instant("13:00"), end: instant("15:00"), title: "私用" }] },
  { name: "find_times", task: "t1", after: "2026-12-07T10:00:00" },
])("通話に無い参照や識別子・題名・曖昧な日時を許さない %#", input => {
  expect(toolRequest.safeParse(input).success).toBe(false);
});
