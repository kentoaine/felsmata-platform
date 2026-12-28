import { expect, it } from "vitest";
import { DEFAULT_PLACEMENT_HABIT, placementHabit, type PlacementSample } from "../src/index.js";

const now = Date.parse("2026-12-07T15:00:00+09:00");
const timeZone = "Asia/Tokyo";
const at = Date.parse("2026-12-07T10:00:00+09:00");
const sample: PlacementSample = { actionId: "a", taskId: "t", load: "normal", kind: "started", at, place: "work" };
const habit = (...samples: PlacementSample[]) => placementHabit({ now, timeZone, samples });

it("反応と集中が空なら補正も実績もない", () => {
  expect(habit()).toEqual(DEFAULT_PLACEMENT_HABIT);
});

it("タイマー満了は開始として、集中分と時間帯・場所の傾向を完了扱いだった時と同じく一度だけ数える", () => {
  const timed: PlacementSample = { ...sample, kind: "started", activeSeconds: 900, undated: true };
  const session = habit(sample, timed);
  expect(session).toEqual(habit(sample, { ...timed, kind: "completed" }));
  expect(session.startedActions?.has(sample.actionId)).toBe(true);
  expect(session.times).toHaveLength(1);
  expect(session.places[0]).toMatchObject({ done: 1, total: 1 });
  expect(session.undatedToday).toEqual({ minutes: 15, completedWithoutTimer: false });
  expect(session.doneMinutesToday).toBe(15);
});

it("最初の反応は1/6、同じ方向の5件で半分、反対の反応で弱まる", () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ ...sample, at: at + i * 60000 }));
  for (const group of [[sample], five]) {
    const weight = group.length === 1 ? 1 / 6 : 0.5;
    expect(habit(...group).times).toEqual([{ load: "normal", startMinute: 600, weight }]);
    expect(habit(...group).places).toEqual([{ place: "work", done: group.length, total: group.length, weight }]);
  }
  expect(habit(sample, { ...sample, kind: "not_now" }).times).toEqual([]);
  expect(habit({ ...sample, kind: "lighter" }).times[0]?.weight).toBe(-1 / 6);
});

it("時間帯と負荷を分け、場所違いは時刻に、時間がない返事は場所に効かせない", () => {
  const result = habit(sample, { ...sample, load: "light", kind: "not_now", reason: "no_time" },
    { ...sample, at: now, kind: "not_now", reason: "wrong_place", place: "home" });
  expect(result.times).toHaveLength(2);
  expect(result.places).toEqual([{ place: "home", done: 0, total: 1, weight: -1 / 6 }, { place: "work", done: 1, total: 1, weight: 1 / 6 }]);
});

it("同じ行動で気が乗らないが3件になったときだけ分け直しを勧める", () => {
  const no: PlacementSample = { ...sample, kind: "not_now", reason: "not_feeling" };
  expect(habit(no, no, { ...no, actionId: "b" }, { ...no, reason: "wrong_place" }).breakdownSuggestions).toEqual([]);
  expect(habit(no, no, no, no).breakdownSuggestions).toEqual([{ actionId: "a", taskId: "t" }]);
});

it("実際に進んだ後は古い見送りを引き継がず、再び3回見送った行動だけ分け直す", () => {
  const no: PlacementSample = { ...sample, kind: "not_now", reason: "not_feeling" };
  const progress = { ...sample, at: at + 60_000, activeSeconds: 120 };
  const later = { ...no, at: at + 180_000 };
  const responses: PlacementSample[] = [no, no, no, { ...no, reason: "no_time" }, later, later, progress];
  expect(habit(...responses).breakdownSuggestions).toEqual([]);
  expect(habit(...responses.reverse()).breakdownSuggestions).toEqual([]);
  expect(habit(...responses, later).breakdownSuggestions).toEqual([{ actionId: "a", taskId: "t" }]);
  expect(habit(no, no, no, { ...progress, activeSeconds: 0 }).breakdownSuggestions).toHaveLength(1);
});

it("同じ時間・場所で好みが変わったら、件数を保ったまま新しい反応を優先する", () => {
  const old = { ...sample, at: at - 60 * 86400000 };
  const no: PlacementSample = { ...sample, kind: "not_now" };
  const result = habit(old, no);
  expect(result.places[0]).toMatchObject({ place: "work", done: 1, total: 2 });
  expect(result.places[0]?.weight).toBeLessThan(0);
  expect(result.times[0]?.weight).toBeLessThan(0);
  expect(habit({ ...no, at: old.at }, sample).times[0]?.weight).toBeGreaterThan(0);
});

it("期限のない行動の今日の実績だけを分け、未計測の完了は実働にも好みの時間帯にも変換しない", () => {
  const manual: PlacementSample = { ...sample, kind: "completed", undated: true };
  const timed = { ...manual, activeSeconds: 1500 };
  const other = { ...timed, actionId: "b", undated: false };
  expect(habit(manual)).toMatchObject({
    undatedToday: { minutes: 0, completedWithoutTimer: true }, doneMinutesToday: 0, times: [], places: [],
  });
  expect(habit({ ...manual, at: Date.parse("2026-12-07T03:59:00+09:00") }).undatedToday).toBeUndefined();
  expect(habit(manual, timed, other)).toMatchObject({
    undatedToday: { minutes: 25, completedWithoutTimer: false }, doneMinutesToday: 50,
  });
  expect(habit(timed, manual)).toEqual(habit(timed));
});

it("朝4時で計画日を分け、休憩を除いた実績を1度だけ上限から引く", () => {
  const focus: PlacementSample = { ...sample, kind: "completed", load: "heavy", activeSeconds: 900 };
  const early = Date.parse("2026-12-07T03:59:00+09:00");
  const result = habit({ ...focus, at: early }, { ...focus, at: early + 60_000 },
    { ...sample, load: "heavy" }, focus, { ...focus, load: "light", actionId: "b", activeSeconds: 301 });
  expect(result.doneMinutesToday).toBe(35);
  expect(result.doneHeavyMinutesToday).toBe(30);
  expect(result.heavySecondsToday).toEqual(new Map([["a", 1800]]));
  expect(result.places[0]?.total).toBe(4);
  expect(result.times.map(t => t.startMinute)).toContain(1560);
});

it("開始の返事と同時刻の未終了の集中も、時間と場所の学習に1回だけ数える", () => {
  const focus = { ...sample, activeSeconds: 0, place: undefined };
  expect(habit(sample, sample).places[0]?.total).toBe(2);
  expect(habit(sample, focus)).toEqual(habit(sample));
  expect(habit(focus, sample)).toEqual(habit(sample));
});

it("90日より前、未来、時刻が不正な反応を含めない", () => {
  expect(habit({ ...sample, at: now - 90 * 86400000 }, { ...sample, at: now + 1 }, { ...sample, at: NaN })).toEqual(DEFAULT_PLACEMENT_HABIT);
});

it("入力を変更せず、順番によらずタイムゾーンの時計で学ぶ", () => {
  const samples = Object.freeze([Object.freeze(sample), { ...sample, at: now }]);
  const result = placementHabit({ now, timeZone, samples });
  expect(habit(...[...samples].reverse())).toEqual(result);
  expect(result.times.map(t => t.startMinute)).toEqual([600, 840]);
  expect(placementHabit({ now, timeZone: "UTC", samples }).times.map(t => t.startMinute)).toEqual([360, 1440]);
});
