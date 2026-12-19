import { withoutInterval, type FreeWindow, type PlacementReasonKey, type PlaceTendency } from "@felsmata/rhythm";
import type { z } from "zod";
import type { memoryContext, PlaceKind } from "./memory-context";
import { loads, type Bands, type Load } from "./time-preferences";

type PlaceContext = Extract<z.infer<typeof memoryContext>, { contextKind: "place" }>["context"];
export interface PlacePreference { context: PlaceContext; created_at: string }
export interface PlaceTag { kind: PlaceKind; name?: string }
export interface PlaceSpan extends PlaceTag, FreeWindow {}
export type PlaceReason = "memory_suits" | "record_suits" | "deadline_over_avoid" | "location";
export interface BlockPlace extends PlaceTag { reason: PlaceReason }

/**
 * 同じ場所の予定にはさまれた空きを、その場所で過ごすとみなす上限。
 * 空きコマや昼休み（〜3時間）は含め、それより長い空きは帰宅や移動もありうるので場所を決めない。
 */
const SAME_PLACE_GAP_MS = 180 * 60_000;

export function placeKey(name: string) {
  return name.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}

/** 実績を場所ごとに数える鍵。名前があれば種類と名前、無ければ種類だけ。 */
export function placeSampleKey({ kind, name }: PlaceTag): string {
  return name === undefined ? kind : `${kind}:${placeKey(name)}`;
}

function samePlace(a: PlaceTag, b: PlaceTag) {
  if (a.kind !== b.kind) return false;
  return a.name === undefined || b.name === undefined ? a.name === b.name : placeKey(a.name) === placeKey(b.name);
}

function tag({ kind, name }: PlaceTag): PlaceTag {
  return name === undefined ? { kind } : { kind, name };
}

interface PlacedEvent { start: string; end: string; noTaskOnly?: boolean; place?: PlaceTag }
interface Stay extends PlaceTag { start: string; end: string }

/** 端末が伝えた滞在を先に使い、残りの空きは同じ場所の予定にはさまれたときだけその場所とみなす。 */
export function placeTimeline(events: readonly PlacedEvent[], stays: readonly Stay[] = []): PlaceSpan[] {
  const told = stays.map(stay => ({ start: Date.parse(stay.start), end: Date.parse(stay.end), ...tag(stay) }))
    .filter(span => span.start < span.end).sort((a, b) => a.start - b.start || a.end - b.end);
  const timed = events.filter(event => !event.noTaskOnly)
    .map(event => ({ start: Date.parse(event.start), end: Date.parse(event.end), place: event.place }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const between: PlaceSpan[] = [];
  let previous = timed[0];
  for (const event of timed.slice(1)) {
    if (!previous) break;
    const gap = event.start - previous.end;
    if (gap > 0 && gap <= SAME_PLACE_GAP_MS && previous.place && event.place && samePlace(previous.place, event.place)) {
      between.push({ start: previous.end, end: event.start, ...tag(previous.place) });
    }
    if (event.end >= previous.end) previous = event;
  }
  const inferred = told.reduce<PlaceSpan[]>(withoutInterval, between);
  return [...told, ...inferred].sort((a, b) => a.start - b.start || a.end - b.end);
}

function emptyBands(): Bands {
  return { heavy: { avoid: [], suits: [] }, normal: { avoid: [], suits: [] }, light: { avoid: [], suits: [] } };
}

/** 名前で指した記憶を種類だけの記憶より優先し、同じ確かさなら新しい記憶を使う。 */
function matchRank({ context }: PlacePreference, span: PlaceSpan): number {
  if (context.name !== undefined) return span.name !== undefined && placeKey(context.name) === placeKey(span.name) ? 2 : 0;
  return context.place === span.kind ? 1 : 0;
}

/**
 * 実績からの傾向は、その場所と負荷に本人の記憶が当たらないときだけ、重い行動の置き場所にだけ使う。
 * 軽い行動まで寄せたり外したりすると、推測だけでほかの場所の空きを使わなくなるため。
 */
function tendencyStance(tendency: PlaceTendency | undefined, load: Load): PlaceTendency["stance"] | undefined {
  return load === "heavy" ? tendency?.stance : undefined;
}

export function placeBandsFor(spans: readonly PlaceSpan[], preferences: readonly PlacePreference[] = [],
  tendencies: readonly PlaceTendency[] = []): Bands {
  const bands = emptyBands();
  if (!preferences.length && !tendencies.length) return bands;
  const newest = [...preferences].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const byPlace = new Map(tendencies.map(tendency => [tendency.place, tendency]));
  for (const span of spans) {
    for (const load of loads) {
      const applicable = newest.filter(({ context }) => context.load === load || context.load === "any");
      const chosen = applicable.find(p => matchRank(p, span) === 2) ?? applicable.find(p => matchRank(p, span) === 1);
      const stance = chosen?.context.stance ?? tendencyStance(byPlace.get(placeSampleKey(span)), load);
      if (stance) bands[load][stance].push({ start: span.start, end: span.end });
    }
  }
  return bands;
}

function union(windows: readonly FreeWindow[]): FreeWindow[] {
  return [...windows].sort((a, b) => a.start - b.start).reduce<FreeWindow[]>((joined, window) => {
    const last = joined.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else joined.push({ ...window });
    return joined;
  }, []);
}

function isEmpty(bands: Bands) {
  return loads.every(load => !bands[load].avoid.length && !bands[load].suits.length);
}

/** 時間帯と場所のどちらかで向かないと言われた帯は避け、向く帯はその残りから選ぶ。 */
export function withPlaceBands(time: Bands, place: Bands): Bands {
  if (isEmpty(place)) return time;
  const merged = emptyBands();
  for (const load of loads) {
    const avoid = union([...time[load].avoid, ...place[load].avoid]);
    merged[load] = { avoid, suits: avoid.reduce<FreeWindow[]>(withoutInterval, union([...time[load].suits, ...place[load].suits])) };
  }
  return merged;
}

function covers(windows: readonly FreeWindow[], block: FreeWindow) {
  return windows.some(w => w.start <= block.start && block.end <= w.end);
}

function overlaps(windows: readonly FreeWindow[], block: FreeWindow) {
  return windows.some(w => w.start < block.end && block.start < w.end);
}

/** `memory` は本人の記憶だけから作った帯。`place` は実績の傾向も含めた帯。 */
export function placeOf(block: FreeWindow, load: Load, spans: readonly PlaceSpan[], place: Bands, memory: Bands): BlockPlace | undefined {
  const span = spans.find(s => s.start <= block.start && block.start < s.end);
  if (!span) return undefined;
  const reason: PlaceReason = covers(memory[load].suits, block) ? "memory_suits"
    : covers(place[load].suits, block) ? "record_suits"
      : overlaps(place[load].avoid, block) ? "deadline_over_avoid" : "location";
  return { ...tag(span), reason };
}

const PLACE_KEYS: Partial<Record<PlacementReasonKey, PlacementReasonKey>> = {
  time_suits_heavy: "place_suits_heavy", time_suits_light: "place_suits_light", time_suits: "place_suits",
};

/** rhythm は帯の出どころを知らない。理由が場所の記憶だけから来たときは場所の理由に言い換える。 */
export function placeAwareReason(key: PlacementReasonKey | undefined, focus: readonly (FreeWindow & { load: Load })[],
  time: Bands, place: Bands): PlacementReasonKey | undefined {
  if (!key || isEmpty(place)) return key;
  const placeVariant = PLACE_KEYS[key];
  if (placeVariant) {
    const first = [...focus].sort((a, b) => a.start - b.start)
      .find(f => covers(time[f.load].suits, f) || covers(place[f.load].suits, f));
    return first && !covers(time[first.load].suits, first) ? placeVariant : key;
  }
  if (key === "time_avoid" && loads.every(load => !time[load].avoid.length)) return "place_avoid";
  return key;
}
