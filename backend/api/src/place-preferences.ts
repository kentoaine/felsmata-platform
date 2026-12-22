import { withoutInterval, type FreeWindow, type PlaceTendency } from "@felsmata/rhythm";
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

export function placeBandsFor(spans: readonly PlaceSpan[], preferences: readonly PlacePreference[] = []): Bands {
  const bands = emptyBands();
  if (!preferences.length) return bands;
  const newest = [...preferences].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const span of spans) {
    for (const load of loads) {
      const applicable = newest.filter(({ context }) => context.load === load || context.load === "any");
      const chosen = applicable.find(p => matchRank(p, span) === 2) ?? applicable.find(p => matchRank(p, span) === 1);
      const stance = chosen?.context.stance;
      if (stance) bands[load][stance].push({ start: span.start, end: span.end });
    }
  }
  return bands;
}

function covers(windows: readonly FreeWindow[], block: FreeWindow) {
  return windows.some(w => w.start <= block.start && block.end <= w.end);
}

function overlaps(windows: readonly FreeWindow[], block: FreeWindow) {
  return windows.some(w => w.start < block.end && block.start < w.end);
}

export function placeOf(block: FreeWindow, load: Load, spans: readonly PlaceSpan[], memory: Bands,
  tendencies: readonly PlaceTendency[] = []): BlockPlace | undefined {
  const span = spans.find(s => s.start <= block.start && block.start < s.end);
  if (!span) return undefined;
  const learned = tendencies.some(t => t.place === span.kind && t.weight > 0 && block.end <= span.end);
  const reason: PlaceReason = covers(memory[load].suits, block) ? "memory_suits"
    : overlaps(memory[load].avoid, block) ? "deadline_over_avoid" : learned ? "record_suits" : "location";
  return { ...tag(span), reason };
}
