import { describe, expect, it } from "vitest";
import { deferLadder, upcoming } from "../../../src/calls/scheduling/ring-queue";
import { rules } from "./ring-support";

it("寝る準備以降に重なった用件は夜の連絡だけを就寝前まで繰り延べる", () => {
  const now = Date.parse("2026-12-08T22:50:00+09:00");
  const date = "2026-12-08";
  const settings = rules({ eveningMinutes: 1370, ladder: { plan: { date, blocks: [], outlooks: [] } } });
  const waiting = [
    { kind: "evening", at: now, date },
    { kind: "checkin", at: now, subject: { type: "at_risk", date } },
  ] as const;
  const at = now + 45 * 60_000;
  expect(deferLadder(settings, waiting, at, now, true)).toEqual([{ kind: "evening", date, at, retry: "notify" }]);
  expect(deferLadder(settings, waiting, now + 70 * 60_000, now, true)).toEqual([]);
});

describe("upcoming", () => {
  it("過ぎた着信を捨て、時刻順にして重複を除く", () => {
    const now = Date.parse("2026-12-07T08:00:00+09:00");
    const result = upcoming([
      { at: now + 60_000, kind: "checkin" },
      { at: now - 3_600_000, kind: "morning" },
      { at: now + 60_000, kind: "evening" },
      { at: now + 30_000, kind: "morning" },
    ], now);
    expect(result.map((call) => call.kind)).toEqual(["morning", "checkin"]);
  });

  it("通常着信は10分前まで、声かけは2分超過で候補から外す", () => {
    const now = Date.parse("2026-12-07T08:00:00+09:00");
    const result = upcoming([
      { at: now - 600_000, kind: "morning" },
      { at: now - 599_999, kind: "checkin" },
      { at: now - 120_001, kind: "nudge" },
      { at: now - 120_000, kind: "nudge" },
    ], now);
    expect(result.map(call => call.at)).toEqual([now - 599_999, now - 120_000]);
  });

  it("同時刻の必須通知は先に待っていた順に並べ、締切を迎えた行動を除く", () => {
    const now = Date.parse("2026-12-07T08:00:00+09:00");
    const action = (actionId: string, queuedFrom: number, dueAt: number) => ({
      at: now, kind: "nudge" as const, queuedFrom,
      subject: { type: "action" as const, actionId, dueAt, mustToday: true },
    });
    const first = action("first", now - 60_000, now + 1);
    const second = action("second", now - 30_000, now + 1);
    const expired = action("expired", now - 90_000, now);
    expect(upcoming([second, expired, first, second], now)).toEqual([first, second]);
  });
});
