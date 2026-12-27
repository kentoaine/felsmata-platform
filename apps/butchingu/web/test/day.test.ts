import { expect, it } from "vitest";
import { msUntilNextDay, todayLabel } from "../src/day";

it("今日を東京の 4 時で区切る", () => {
  expect(todayLabel(new Date("2026-12-09T18:59:00Z"))).toBe("12月9日（水）");
  expect(todayLabel(new Date("2026-12-09T19:00:00Z"))).toBe("12月10日（木）");
});

it("次の東京 4 時までの時間を返す", () => {
  expect(msUntilNextDay(new Date("2026-12-09T18:59:00Z"))).toBe(60_000);
  expect(msUntilNextDay(new Date("2026-12-09T19:00:00Z"))).toBe(86_400_000);
  expect(msUntilNextDay(new Date("2026-12-09T18:59:59.250Z"))).toBe(750);
  expect(msUntilNextDay(new Date("2026-12-10T03:00:00Z"))).toBe(16 * 3_600_000);
});

it("会議用の日付は東京の午前 0 時に切り替わり、計画日は午前 4 時まで続く", () => {
  const midnight = new Date("2027-01-01T00:00:00+09:00");
  expect(msUntilNextDay(new Date(midnight.getTime() - 1), "calendar")).toBe(1);
  expect(msUntilNextDay(midnight, "calendar")).toBe(86_400_000);
  expect(msUntilNextDay(midnight)).toBe(4 * 3_600_000);
  expect(todayLabel(midnight)).toBe("12月31日（木）");
});
