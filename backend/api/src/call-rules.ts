import { addDays, atLocal, localDate } from "@felsmata/rhythm";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** 予定の前後に空ける長さ。 */
export const EVENT_BUFFER_MS = 10 * MINUTE;
/** 1 回の着信が鳴っている長さの見込み。この間に予定が始まらないようにする。 */
export const CALL_SPAN_MS = 3 * MINUTE;
/** 朝・夜に出なかったとき、鳴らし直すまでの長さ。 */
export const RETRY_AFTER_MS = 10 * MINUTE;
const CHECKIN_NEAR_ANCHOR_MS = 45 * MINUTE;
const CHECKIN_SPACING_MS = 90 * MINUTE;
const MAX_CHECKINS = 4;
/** 合意した開始時刻から、取りかかっていなければ電話するまでの長さ。 */
export const NUDGE_AFTER_MS = 5 * MINUTE;
/** 合意した時刻のこれだけ前からの集中は、その合意どおりに始めたとみなす。 */
export const NUDGE_EARLY_START_MS = 30 * MINUTE;
const MAX_NUDGES = 20;

/** 朝・夜を設定時刻からずらしてよい範囲。朝は起こさないよう前にずらさない。夜は就寝時刻を越えない。 */
const SHIFT = {
  morning: { earlier: 0, later: 3 * HOUR },
  evening: { earlier: 2 * HOUR, later: 2 * HOUR },
} as const;

export type AnchorKind = keyof typeof SHIFT;
export interface Span { start: number; end: number }

/** アプリが送る規則。予定はタイトルを持たず、時間帯だけ。時刻はエポックミリ秒。 */
export interface CallRules {
  timeZone: string;
  morningMinutes: number | null;
  eveningMinutes: number | null;
  bedtimeMinutes: number;
  busy: Span[];
  avoidCalls?: Span[];
  /** 声かけの候補。予定が終わる時刻で、ここにバッファを足して置く。 */
  checkinAfter: number[];
}

export interface Placed { at: number; kind: AnchorKind | "checkin" | "nudge"; date?: string }

/** 予定とその前後のバッファに、鳴っている間が少しでも重なれば空いていない。区間は始まりを含み終わりを含まない。 */
export function isFree(busy: Span[], at: number): boolean {
  return !busy.some((span) => span.start - EVENT_BUFFER_MS < at + CALL_SPAN_MS && span.end + EVENT_BUFFER_MS > at);
}

export function allowsCall(rules: CallRules | undefined, at: number): boolean {
  return !rules?.avoidCalls?.some((span) => span.start < at + CALL_SPAN_MS && span.end > at);
}

function occupied(rules: CallRules): Span[] {
  return rules.avoidCalls?.length ? [...rules.busy, ...rules.avoidCalls] : rules.busy;
}

function nearest(times: number[], target: number): number | undefined {
  return [...times].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0];
}

/**
 * ある日の朝か夜を置く。設定時刻が空いていればそのまま、ふさがっていれば範囲の中で最も近い空きへ。
 * 空きがなければ予定の切れ目か設定時刻。本人が避けると決めた帯には置かない。
 */
export function placeAnchor(rules: CallRules, kind: AnchorKind, date: string): number | null {
  const minutes = kind === "morning" ? rules.morningMinutes : rules.eveningMinutes;
  if (minutes === null) return null;
  const target = atLocal(date, minutes, rules.timeZone);
  const from = target - SHIFT[kind].earlier;
  let to = target + SHIFT[kind].later;
  if (kind === "evening") to = Math.max(target, Math.min(to, atLocal(date, rules.bedtimeMinutes, rules.timeZone) - CALL_SPAN_MS));
  const inside = (at: number) => at >= from && at <= to;
  const busy = occupied(rules);
  const candidates = [target, ...busy.flatMap((span) => [span.end + EVENT_BUFFER_MS, span.start - EVENT_BUFFER_MS - CALL_SPAN_MS])];
  const free = nearest(candidates.filter((at) => inside(at) && isFree(busy, at)), target);
  if (free !== undefined) return free;
  const breaks = busy.map((span) => span.end)
    .filter((at) => inside(at) && allowsCall(rules, at) && !busy.some((other) => other.start < at && other.end > at));
  return nearest(breaks, target) ?? (allowsCall(rules, target) ? target : null);
}

/** done の日付まで鳴らし終えたとして、now より後に来る次の朝か夜。 */
export function nextAnchor(rules: CallRules, kind: AnchorKind, now: number, done: string | undefined): Placed | null {
  if ((kind === "morning" ? rules.morningMinutes : rules.eveningMinutes) === null) return null;
  const today = localDate(now, rules.timeZone);
  for (let offset = -1; offset <= 8; offset += 1) {
    const date = addDays(today, offset);
    if (done !== undefined && date <= done) continue;
    const at = placeAnchor(rules, kind, date);
    if (at !== null && at > now) return { at, kind, date };
  }
  return null;
}

/** 声かけの候補にバッファを足し、空いていて、朝夜から離れていて、間隔が空いているものだけを残す。 */
export function placeCheckins(rules: CallRules, now: number): Placed[] {
  const busy = occupied(rules);
  const anchorsNear = (at: number) => (["morning", "evening"] as const)
    .flatMap((kind) => [-1, 0].map((offset) => placeAnchor(rules, kind, addDays(localDate(at, rules.timeZone), offset))))
    .filter((anchor): anchor is number => anchor !== null);
  const placed: Placed[] = [];
  for (const at of [...rules.checkinAfter].map((after) => after + EVENT_BUFFER_MS).sort((a, b) => a - b)) {
    const last = placed.at(-1);
    if (at <= now || !isFree(busy, at) || (last && at - last.at < CHECKIN_SPACING_MS)) continue;
    if (anchorsNear(at).some((anchor) => Math.abs(anchor - at) < CHECKIN_NEAR_ANCHOR_MS)) continue;
    placed.push({ at, kind: "checkin" });
    if (placed.length === MAX_CHECKINS) break;
  }
  return placed;
}

/** 次の朝・次の夜・声かけを時刻順に。done は種類ごとに鳴らし終えた最後の日付。 */
export function planCalls(rules: CallRules, now: number, done: Partial<Record<AnchorKind, string>>): Placed[] {
  return [nextAnchor(rules, "morning", now, done.morning), nextAnchor(rules, "evening", now, done.evening), ...placeCheckins(rules, now)]
    .filter((call): call is Placed => call !== null)
    .sort((a, b) => a.at - b.at);
}

/**
 * 通話で合意した開始時刻（タスクの planned_at）ごとに、その5分後の電話を置く。
 * 合意の30分前から電話の時刻までに集中を始めていれば置かない。予定は避けない（本人がその時刻にやると決めたため）。
 */
export function placeNudges(agreed: readonly number[], focusStarts: readonly number[], now: number, rules?: CallRules): Placed[] {
  return [...new Set(agreed)]
    .map((start) => ({ start, at: start + NUDGE_AFTER_MS }))
    .filter(({ start, at }) => at > now && allowsCall(rules, at)
      && !focusStarts.some((started) => started >= start - NUDGE_EARLY_START_MS && started <= at))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_NUDGES)
    .map(({ at }) => ({ at, kind: "nudge" as const }));
}

/** 鳴らし直しも予定を避ける。避けられないときは鳴らし直さない。 */
export function retryAfter(rules: CallRules | undefined, rangAt: number): number | null {
  const at = rangAt + RETRY_AFTER_MS;
  return !rules || isFree(occupied(rules), at) ? at : null;
}
