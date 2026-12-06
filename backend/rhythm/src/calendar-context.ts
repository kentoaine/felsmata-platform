import { busyBetween, type Interval } from "./day.js";
import { MINUTE, localDate, parse } from "./time.js";
import type { CalendarEvent, RhythmInput } from "./types.js";

const SHIFT = /^(?:固定勤務|勤務(?:シフト)?|日勤|夜勤|早番|遅番|アルバイト|バイト|シフト|(?:work |day |night )?shift)$/iu;
const DAY_OFF = /^(?:休日|祝日|振替休日|休み|公休|代休|有休|有給(?:休暇)?|休暇|day off|public holiday|annual leave)$/iu;
const POST_SHIFT_MINUTES = 30;

export function calendarHolds({ events, timeZone }: RhythmInput, from: number, to: number, occupied: Interval[]) {
  const rest: Interval[] = [], travel: Interval[] = [];
  const timed = events.filter(e => !e.allDay && e.category !== "free")
    .sort((a, b) => parse(a.start) - parse(b.start) || parse(a.end) - parse(b.end) || a.id.localeCompare(b.id));
  for (const event of events) {
    if (event.allDay && event.category !== "free" && DAY_OFF.test(event.title.trim())) {
      rest.push([parse(event.start), parse(event.end)]);
    }
  }
  let latestEnding: CalendarEvent | undefined;
  for (const current of timed) {
    const previous = latestEnding;
    if (!previous || parse(current.end) > parse(previous.end)) latestEnding = current;
    const destination = current.location?.trim();
    const origin = previous?.location?.trim();
    if (!current.fixed || !previous?.fixed || !origin || !destination || destination === origin) continue;
    const departure = parse(previous.end), arrival = parse(current.start);
    if (arrival <= departure || arrival <= from || departure >= to) continue;
    const minutes = current.travelBeforeMinutes;
    if (minutes !== undefined && Number.isFinite(minutes) && minutes >= 0) {
      if (minutes > 0) travel.push([Math.max(departure, arrival - minutes * MINUTE), arrival]);
    } else if ((departure >= from && arrival <= to) || localDate(departure, timeZone) === localDate(arrival, timeZone)) {
      travel.push([departure, arrival]);
    }
  }
  const priorNight = from - 24 * 60 * MINUTE;
  const shifts = timed.filter(event => event.fixed && SHIFT.test(event.title.trim()) &&
    parse(event.end) >= priorNight && parse(event.end) < to);
  if (!shifts.length) return { rest, travel };
  const busy = [...busyBetween(events, priorNight, from), ...occupied, ...travel].sort((a, b) => a[0] - b[0]);
  busy.push([to, to]);
  for (const event of shifts) {
    let cursor = parse(event.end);
    let remaining = POST_SHIFT_MINUTES * MINUTE;
    for (const [start, end] of busy) {
      const until = Math.min(to, start, cursor + remaining);
      if (until > cursor) {
        if (until > Math.max(from, cursor)) rest.push([Math.max(from, cursor), until]);
        remaining -= until - cursor;
      }
      cursor = Math.max(cursor, end);
      if (remaining === 0 || cursor >= to) break;
    }
  }
  return { rest, travel };
}
