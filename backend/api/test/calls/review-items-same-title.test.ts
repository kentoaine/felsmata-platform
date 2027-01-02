import { describe, expect, it } from "vitest";
import type { NotedItem } from "../../src/calls/review/extraction";
import { mergeReviewItems } from "../../src/calls/review/items";

const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const timeZone = "Asia/Tokyo";

function merge(noted: NotedItem[]) {
  return mergeReviewItems({
    callId,
    timeZone,
    open: [],
    weights: [],
    confirmedKeys: new Set(),
    noted,
    result: { items: [] },
    proposals: [],
    reserved: [],
    hideNote: () => false,
  });
}

describe("mergeReviewItems keeps same-title notes (F1 / Opus C1)", () => {
  it("keeps a corrected deadline instead of the earlier one", () => {
    const { linked } = merge([
      { group: "plan", title: "図版を作る", dueAt: "2026-12-14", startAt: null },
      { group: "plan", title: "図版を作る", dueAt: "2026-12-15 18:00", startAt: null },
    ]);
    const dues = linked.filter(row => row.title === "図版を作る").map(row => row.detail.dueAt);
    expect(dues.some(due => due?.includes("2026-12-15"))).toBe(true);
  });

  it("keeps a deadline noted after a start time", () => {
    const { linked } = merge([
      { group: "plan", title: "作業", dueAt: null, startAt: "2026-12-12 18:00" },
      { group: "plan", title: "作業", dueAt: "2026-12-15", startAt: null },
    ]);
    const row = linked.find(item => item.title === "作業");
    expect(row?.detail.startAt).toBeTruthy();
    expect(row?.detail.dueAt).toBeTruthy();
  });

  it("keeps two same-title notes with different dues", () => {
    const { linked } = merge([
      { group: "task", title: "月次報告書を提出する", dueAt: "2026-12-31", startAt: null },
      { group: "task", title: "月次報告書を提出する", dueAt: "2027-01-31", startAt: null },
    ]);
    const dues = linked
      .filter(row => row.title === "月次報告書を提出する")
      .map(row => row.detail.dueAt)
      .filter(Boolean);
    expect(dues.length).toBe(2);
    expect(dues.some(due => due?.includes("2026-12-31"))).toBe(true);
    expect(dues.some(due => due?.includes("2027-01-31"))).toBe(true);
  });
});
