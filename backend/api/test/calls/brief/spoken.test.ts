import { expect, it } from "vitest";
import { spokenTime, type CallEvent } from "../../../src/calls/brief/offers";
import { instant } from "../../planning/student-day";

const time = (value: string) => Date.parse(instant(value));
const zone = "Asia/Tokyo";
const day = { dayStart: time("07:30"), windDown: time("22:30") };
const event = (start: string, end: string, title?: string) => ({ start: time(start), end: time(end), title });
const atFive = (...events: CallEvent[]) => spokenTime(time("17:00"), time("18:00"), "17時", zone, day, events);

it("予定なし、重なる予定をまとめて119分、寝る準備以降は時刻だけで言う", () => {
  expect(atFive()).toBe("17時から60分");
  expect(atFive(event("13:00", "14:59"), event("14:00", "14:50"), event("22:30", "23:55"))).toBe("17時から60分");
});

it("予定の実時間が120分からは、その日に最後に終わる直前の予定を基準にする", () => {
  expect(atFive(event("13:00", "15:00"))).toBe("13時からの予定のあと、17時から60分");
  expect(atFive(event("13:00", "17:00", "ゼミ"), event("14:00", "15:00", "発表"))).toBe("ゼミのあと、17時から60分");
  expect(atFive(event("18:00", "20:00", "食事会"))).toBe("食事会の前、17時から60分");
});

it("前後が分かる場合は直近の予定を二つ示し、案の開始と長さを残す", () => {
  const events = [event("13:00", "14:00"), event("11:00", "12:00"), event("08:00", "09:00")];
  const between = () => spokenTime(time("12:00"), time("12:45"), "12時", zone, day, events);
  expect(between()).toBe("11時からの予定と13時からの予定の合間に、12時から45分");
  events.reverse();
  expect(between()).toBe("11時からの予定と13時からの予定の合間に、12時から45分");
});
