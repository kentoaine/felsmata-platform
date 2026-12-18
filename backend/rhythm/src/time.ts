// タイムゾーンを考えた時刻の計算。Workers でも Node でも動くよう Intl だけを使う。

export const MINUTE = 60_000;
export const PLAN_DAY_START_MINUTE = 4 * 60;

const partsFormatter = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsFormatter.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    partsFormatter.set(timeZone, f);
  }
  return f;
}

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

export function localParts(epoch: number, timeZone: string): LocalParts {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(epoch)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

/** そのタイムゾーンでの、0時からの分。 */
export function localMinuteOfDay(epoch: number, timeZone: string): number {
  const p = localParts(epoch, timeZone);
  return p.hour * 60 + p.minute;
}

export function localDate(epoch: number, timeZone: string): string {
  const p = localParts(epoch, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function planDateFor(now: string, timeZone: string): string {
  return localDate(parse(now) - PLAN_DAY_START_MINUTE * MINUTE, timeZone);
}

/** planDateFor がこの日付に切り替わる瞬間。夏時間の境目でも同じだけ時刻をずらす。 */
export function planDayStart(date: string, timeZone: string): number {
  return atLocal(date, 0, timeZone) + PLAN_DAY_START_MINUTE * MINUTE;
}

function offsetMs(epoch: number, timeZone: string): number {
  const p = localParts(epoch, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(epoch / 1000) * 1000;
}

/** ローカル日付 + 0時からの分 → エポックミリ秒。分は 1440 を超えても負でもよい（翌日・前日に繰り越す）。 */
export function atLocal(date: string, minuteOfDay: number, timeZone: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d) + minuteOfDay * MINUTE;
  const first = guess - offsetMs(guess, timeZone);
  // 夏時間の境目では1回目の推定がずれるので、もう一度合わせる。
  return guess - offsetMs(first, timeZone);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function calendarDaysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

export function parse(iso: string): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`invalid time: ${iso}`);
  return t;
}

/** オフセット付きの ISO 文字列にする（例: 2026-10-31T13:00:00+09:00）。 */
export function iso(epoch: number, timeZone: string): string {
  const p = localParts(epoch, timeZone);
  const off = Math.round(offsetMs(epoch, timeZone) / MINUTE);
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  const milliseconds = new Date(epoch).getUTCMilliseconds();
  const fraction = milliseconds === 0 ? "" : "." + String(milliseconds).padStart(3, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${fraction}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function hm(epoch: number, timeZone: string): string {
  const p = localParts(epoch, timeZone);
  return `${p.hour}:${String(p.minute).padStart(2, "0")}`;
}

/** 15分単位に切り捨て・切り上げ。提案の時刻を読みやすくする。 */
export function floorTo(epoch: number, minutes: number): number {
  const step = minutes * MINUTE;
  return Math.floor(epoch / step) * step;
}

export function ceilTo(epoch: number, minutes: number): number {
  const step = minutes * MINUTE;
  return Math.ceil(epoch / step) * step;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** 「5時間40分」の形。 */
export function durationJa(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}
