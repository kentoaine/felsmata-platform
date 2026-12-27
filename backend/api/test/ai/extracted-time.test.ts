import { describe, expect, it } from "vitest";
import { normalizeDateTime } from "../../src/ai/extracted-time";

describe("日時の形をそろえる", () => {
  it("日付だけを開始時刻に補わず、締切だけを現地の23時59分にする", () => {
    expect(normalizeDateTime("2026-12-10", "America/New_York", "start")).toBeNull();
    expect(normalizeDateTime("2026-12-10", "America/New_York")).toBe("2026-12-11T04:59:00.000Z");
    expect(normalizeDateTime("2026-12-10 18:00:15", "America/New_York", "start")).toBe("2026-12-10T23:00:15.000Z");
  });

  it.each([
    ["2026-12-10T18:00:00+09:00", "2026-12-10T18:00:00+09:00"],
    ["2026-12-10T09:00:00Z", "2026-12-10T09:00:00Z"],
    ["2026-12-10T18:00", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10 18:00:00", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10", "2026-12-10T14:59:00.000Z"],
    ["２０２６-１２-１０　１８：００", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10 18:00+09:00", "2026-12-10T18:00:00+09:00"],
    ["2026-02-30", null],
    ["2026-12-10 25:00", null],
    ["木曜の18時", null],
    ["12/10", null],
    ["2026-13-45T99:00:00+09:00", null],
    [null, null],
  ])("%s → %s", (value, expected) => {
    expect(normalizeDateTime(value, "Asia/Tokyo")).toBe(expected);
  });
});
