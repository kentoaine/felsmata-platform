import { expect, it } from "vitest";
import { matchPreference, matchSchedule, matchSemantic, numberedMemories, semanticNeighbors } from "../../src/memory/memory-matching";
import { memoryRow } from "../../src/models";

const observedAt = "2026-12-20T17:00:00+09:00";
const previous = memoryRow.parse({
  id: crypto.randomUUID(), kind: "long", body: "先に見出しをつける", context_kind: "way", context: null,
  created_at: observedAt, confirmed_at: observedAt, expires_at: null,
});

it("週末をまたぐ時間帯と場所は区分、負荷、名前を区別し、同じ条件の反転だけを矛盾にする", () => {
  const night = { startMinute: 1320, endMinute: 90, load: "any", stance: "avoid", weekdays: [7] } as const;
  const savedTime = memoryRow.parse({ ...previous, context_kind: "time", context: night });
  const sunday = { startMinute: 30, endMinute: 120, weekdays: [1], load: "heavy", stance: "suits" } as const;
  expect(matchPreference({ contextKind: "time", context: { ...sunday, weekdays: [1] } }, [savedTime])).toMatchObject({
    target: "memory", relation: "contradicts", id: previous.id,
  });
  expect(matchPreference({ contextKind: "time", context: { ...sunday, startMinute: 90, weekdays: [1] } }, [savedTime])).toBeUndefined();
  const home = { place: "home", load: "heavy", stance: "suits" } as const;
  const savedPlace = memoryRow.parse({ ...previous, context_kind: "place", context: home });
  expect(matchPreference({ contextKind: "place", context: home }, [savedPlace])).toBe("same");
  expect(matchPreference({ contextKind: "place", context: { ...home, name: "書斎" } }, [savedPlace])).toMatchObject({ relation: "refines" });
  expect(matchPreference({ contextKind: "place", context: { ...home, load: "light" } }, [savedPlace])).toBeUndefined();
});

it("生活の枠が同じなら増やさず、重なる別の予定は端末の元のIDで確認する", () => {
  const original = { id: crypto.randomUUID(), kind: "routine" as const, statement: "授業",
    structured: { weekdays: [6, 3], startMinute: 540, endMinute: 640 } };
  expect(matchSchedule({ ...original, structured: { ...original.structured, weekdays: [3, 6] } }, [original])).toBe("same");
  expect(matchSchedule({ ...original, statement: "演習" }, [original])).toEqual({
    target: "context", relation: "contradicts", before: "授業", id: original.id,
  });
  const once = { id: crypto.randomUUID(), statement: "実習", kind: "commitment" as const, structured: { start: observedAt, end: null } };
  expect(matchSchedule({ ...once, structured: { start: observedAt, end: "2026-12-20T18:00:00+09:00" } }, [once])).toMatchObject({ relation: "refines" });
});

it("意味の候補は同じ種類の新着と語の重なりから絞り、連番だけをモデルに知らせる", () => {
  const active = Array.from({ length: 16 }, (_, index) => ({
    ...previous, id: crypto.randomUUID(), body: "別件" + String(index), confirmed_at: "2026-12-25T00:00:00Z",
  }));
  const rows = semanticNeighbors([...active, previous, { ...previous, confirmed_at: null }, { ...previous, body: "体調の話" }], "見出しをつける");
  expect(rows.length).toBeLessThanOrEqual(12);
  expect(rows).toContain(previous);
  const shown = numberedMemories(rows);
  expect(JSON.stringify(shown)).not.toContain(previous.id);
  expect(shown.map(row => row.index)).toEqual(rows.map((_, index) => index));
  const index = rows.indexOf(previous);
  const claim = { duplicates: [], contradictions: [index], refinements: [] };
  expect(matchSemantic(claim, rows, "昨日は見出しまで進んだ")).toBe("discard");
  expect(matchSemantic(claim, rows, "今は図だけ")).toMatchObject({ id: previous.id, relation: "contradicts" });
  expect(matchSemantic({ ...claim, contradictions: [23] }, rows, "移った")).toBe("discard");
  expect(matchSemantic({ ...claim, duplicates: [index] }, rows, "移った")).toBe("same");
});
