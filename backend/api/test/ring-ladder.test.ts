import { describe, expect, it } from "vitest";
import { placeNudges, planCalls, type CallRules, type LadderPlan } from "../src/call-rules";
import { DAY, start } from "./ring-support";

const minute = 60_000;
const at = (offset: number) => start + offset * minute;
const date = "2026-12-08";
const actionId = crypto.randomUUID();
const taskId = crypto.randomUUID();
const block = { taskId, actionId, start: at(30) };
const outlook = { taskId, dueAt: start + DAY, todayMinutes: 25, outlook: "tight" } as const;
const plan: LadderPlan = { date, blocks: [block], outlooks: [outlook] };
const schedule: CallRules = {
  timeZone: "Asia/Tokyo", morningMinutes: null, eveningMinutes: null, bedtimeMinutes: 1440, busy: [], checkinAfter: [],
  ladder: { plan },
};

describe("計画と声かけの時刻", () => {
  it.each([
    ["normal", true, 5], ["normal", false, 10], ["proactive", false, 5], ["gentle", true, 10],
  ] as const)("%s で今日必須が %s の場合は %i 分後。同じ行動の2枠目は鳴らさない", (intensity, mustToday, wait) => {
    const blocks = [{ ...block, mustToday }, { ...block, start: at(90) }];
    const rules = { ...schedule, ladder: { intensity, plan: { ...plan, blocks } } };
    expect(placeNudges(rules, [block.start], [], start).map(call => call.at)).toEqual([at(30 + wait)]);
    expect(placeNudges(rules, [], [at(30 + wait)], start)).toEqual([]);
  });

  it("締切のない行動、余裕がある行動、見通しが不明な行動は開始時の端末通知で止める", () => {
    for (const outlooks of [[], [{ ...outlook, outlook: "ok" }], [{ ...outlook, outlook: "unknown" }], [{ ...outlook, todayMinutes: 0 }]] as const) {
      const rules = { ...schedule, ladder: { plan: { ...plan, outlooks: [...outlooks] } } };
      expect(placeNudges(rules, [block.start], [], start)).toEqual([]);
    }
  });

  it("同じ計画日の締切は5分後。違う日の計画や取り消した合意では鳴らさない", () => {
    const today = { ...plan, outlooks: [{ ...outlook, dueAt: at(210), outlook: "ok" as const }] };
    const calls = (plan: LadderPlan) => placeNudges({ ...schedule, ladder: { plan } }, [], [], start);
    expect(calls(today).map(call => call.at)).toEqual([at(35)]);
    expect(calls({ ...today, date: "2026-12-07" })).toEqual([]);
    expect(calls({ ...today, blocks: [{ ...block, agreed: true }] })).toEqual([]);
  });

  it("予定の30分前。準備が早ければ準備より前に置き、60分より前には鳴らさない", () => {
    const busy = [
      { start: at(90), end: at(105) },
      { start: at(210), end: at(240), prepareAt: at(165) },
      { start: at(390), end: at(420), prepareAt: at(310) },
    ];
    const calls = planCalls({ ...schedule, busy }, start, {});
    expect(calls.map(call => call.at)).toEqual([at(60), at(159)]);
    expect(planCalls({ ...schedule, busy, ladder: undefined }, start, {})).toEqual([]);
  });
});
