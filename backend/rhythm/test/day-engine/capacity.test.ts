import { expect, it } from "vitest";
import { legacyCapacity } from "../../src/index.js";
import { planningDays } from "../../src/day-engine/bands.js";
import { pieceFor, type PieceRequest } from "../../src/day-engine/piece.js";
import { action, at, day, input } from "./fixtures.js";

it("活動前と寝る準備以降は休み、計画日は朝4時に切り替わる", () => {
  const { today } = planningDays(input());
  expect(today.bands).toEqual([
    { start: at(4), end: at(7, 30), band: 0 },
    { start: at(7, 30), end: at(8, 30), band: 2 },
    { start: at(8, 30), end: at(12, 30), band: 3 },
    { start: at(12, 30), end: at(15, 30), band: 2 },
    { start: at(15, 30), end: at(19, 30), band: 3 },
    { start: at(19, 30), end: at(21, 30), band: 2 },
    { start: at(21, 30), end: at(23), band: 1 },
    { start: at(23), end: at(28), band: 0 },
  ]);
});

it("疲れた直後の90分を低以下にし、今日の調整を明日の見積もりに持ち越さない", () => {
  const { today, future } = planningDays(input({
    now: at(10), days: [day(0, { capacity: legacyCapacity({ rest: "usual", recoveryLow: true, ease: true }) }), day(1)],
    ease: { tiredAt: at(10) },
  }));
  expect(today.limits.total).toBe(216);
  expect(today.bands.find(s => s.start <= at(10) && s.end > at(10))).toMatchObject({ band: 1, end: at(11, 30) });
  expect(future[0]).toMatchObject({ limits: { total: 225, cognitive: 135, physical: 135 } });
  expect(future[0]?.bands).toContainEqual({ start: at(8, 30, 1), end: at(12, 30, 1), band: 3 });
});

it("抑える日に疲れたと答えても0.8倍は1回。90分後は帯の制限だけを外す", () => {
  const { today } = planningDays(input({
    now: at(9), days: [day(0, { capacity: legacyCapacity({ rest: "usual", ease: true }) })], ease: { tiredAt: at(9) },
  }));
  expect(today.limits.total).toBe(240);
  expect(today.bands.find(s => s.start === at(9))).toMatchObject({ band: 1, end: at(10, 30) });
  expect(today.bands.find(s => s.start === at(10, 30))?.band).toBe(2);
});

it("短い日が続いていても端末が短めと判定した日には高を出さず、補正の下限は0.45", () => {
  const short = planningDays(input({ days: [day(0, { capacity: legacyCapacity({ rest: "short" }) })] })).today;
  expect(short.bands.every(s => s.band <= 2)).toBe(true);
  const low = planningDays(input({
    days: [day(0, { capacity: legacyCapacity({ rest: "very_short", recoveryLow: true, ease: true }) })],
  })).today;
  expect(low.limits.total).toBe(135);
});

const request: PieceRequest = {
  remaining: 60, room: 60, band: 3, short: false, must: true, allowStarter: true, lastChance: false,
};

it("身体の負荷にも帯を当て、始めにくい行動は最初だけ15分にする", () => {
  const a = action("a", 60, 1);
  a.demand.physical = 3;
  a.demand.emotional = 3;
  expect(pieceFor(a, request)?.minutes).toBe(15);
  expect(pieceFor(a, { ...request, remaining: 45 })?.minutes).toBe(45);
  expect(pieceFor(a, { ...request, remaining: 45, band: 2 })?.minutes).toBe(25);
  expect(pieceFor(a, { ...request, band: 1 })).toMatchObject({ minutes: 10, starter: true });
  expect(pieceFor(a, { ...request, band: 1, must: false })).toBeUndefined();
});

it("帯0を先に判定し、最後の導入以外の25分作業を許さない", () => {
  const a = action("a", 60, 1);
  expect(pieceFor(a, { ...request, band: 0 })).toBeUndefined();
  expect(pieceFor(a, { ...request, band: 0, lastChance: true })).toMatchObject({ minutes: 10, starter: true });
  expect(pieceFor(a, { ...request, band: 0, lastChance: true, allowStarter: false })).toBeUndefined();
});

it("もともと5分ならそのまま、分割なら両方を10分以上にする", () => {
  expect(pieceFor(action("a", 5), { ...request, remaining: 5 })?.minutes).toBe(5);
  expect(pieceFor(action("a", 55), { ...request, remaining: 55 })?.minutes).toBe(45);
  expect(pieceFor(action("a", 18), { ...request, remaining: 18, room: 10 })).toBeUndefined();
  expect(pieceFor({ ...action("a", 60), splittable: false }, request)?.minutes).toBe(60);
});
