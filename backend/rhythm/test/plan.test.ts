import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildPlan, napInterval, planDateFor, type ChooserInput, type SlotChooser, type TodayResponse } from "../src/index.js";
import { sleepWindow } from "../src/sleep.js";
import { atLocal, iso } from "../src/time.js";
import { events, student } from "./fixtures.js";

const tz = "Asia/Tokyo";
const at = (date: string, h: number, m = 0) => iso(atLocal(date, h * 60 + m, tz), tz);

describe("time", () => {
  it("round-trips local times, including across DST", () => {
    expect(at("2026-11-02", 13)).toBe("2026-11-02T13:00:00+09:00");
    expect(at("2026-11-02", 24 + 0, 15)).toBe("2026-11-03T00:15:00+09:00");
    const ny = "America/New_York";
    expect(iso(atLocal("2026-11-01", 9 * 60, ny), ny)).toBe("2026-11-01T09:00:00-05:00");
    expect(iso(atLocal("2026-10-31", 9 * 60, ny), ny)).toBe("2026-10-31T09:00:00-04:00");
  });

  it("treats the small hours as the previous plan day", () => {
    expect(planDateFor("2026-11-03T01:30:00+09:00", tz)).toBe("2026-11-02");
    expect(planDateFor("2026-11-03T06:00:00+09:00", tz)).toBe("2026-11-03");
  });
});

describe("sleep window", () => {
  it("keeps the usual wake time when it already leaves enough preparation for the first event", () => {
    const w = sleepWindow(student());
    expect(iso(w.wakeTomorrow, tz)).toBe(at("2026-11-03", 7, 30));
    expect(iso(w.latestBedtime, tz)).toBe(at("2026-11-02", 23, 45));
    expect(w.debt).toBe(110);
    // 寝不足の翌日は寝る準備を30分早める。
    expect(iso(w.windDown, tz)).toBe(at("2026-11-02", 22, 15));
    expect(iso(w.caffeineCutoff, tz)).toBe(at("2026-11-02", 17, 45));
  });

  it("does not automatically add the allowed drift on a free morning", () => {
    const w = sleepWindow(student({ events: events.filter((e) => e.id !== "e4") }));
    expect(iso(w.wakeTomorrow, tz)).toBe(at("2026-11-03", 7, 30));
  });

  it("never plans for less than 7 hours of sleep", () => {
    const input = student();
    input.profile.sleepNeedMinutes = 300;
    const w = sleepWindow(input);
    expect((w.wakeTomorrow - w.latestBedtime) / 60_000).toBe(420 + 15);
  });

  it("does not assume sleep debt when last night is unknown", () => {
    const input = student({ sleep: [] });
    expect(sleepWindow(input).debt).toBe(0);
  });
});

describe("plan", () => {
  it("正午をまたぐ空きでは正午から20分を取り、プロフィールの最終開始時刻までに入らなければ返さない", () => {
    const input = student({ now: "2026-11-02T09:00:00+09:00" });
    input.profile.napLatestStartMinute = 13 * 60;
    const noon = atLocal(input.date, 12 * 60, tz);
    const minute = 60_000;
    expect(napInterval(input, [noon - 30 * minute, noon + 20 * minute])).toEqual([noon, noon + 20 * minute]);
    expect(napInterval(input, [noon - 30 * minute, noon + 19 * minute])).toBeUndefined();
    expect(napInterval(input, [noon + 60 * minute, noon + 90 * minute])).toEqual([noon + 60 * minute, noon + 80 * minute]);
    expect(napInterval(input, [noon + 61 * minute, noon + 90 * minute])).toBeUndefined();
  });

  it("suggests a short nap right now after a short night", async () => {
    const plan = await buildPlan(student());
    expect(plan.now).toMatchObject({ kind: "nap", title: "昼寝 20分", reason: "昨夜は5時間40分だったから" });
    expect(plan.now?.evidence).toContain("brooksLack2006");
  });

  it("carries the chosen task UUID into now without resolving duplicate titles", async () => {
    const taskId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const input = student({ now: "2026-11-02T13:20:00+09:00", sleep: [], meals: { lunch: { eaten: true } },
      tasks: [{ id: taskId, title: "同じ名前", remainingMinutes: 40 },
        { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "同じ名前", remainingMinutes: 40 }] });
    const chooser: SlotChooser = { choose: async input => input.slots.map(slot => ({ slotId: slot.id, choice: "task" })) };
    const plan = await buildPlan(input, chooser);
    expect(plan.now?.kind).toBe("task");
    const chosen = plan.slots.map(slot => slot.chosen).find(candidate => candidate?.start === plan.now?.start && candidate?.end === plan.now?.end);
    expect(chosen?.taskId).toBeDefined();
    expect(plan.now?.taskId).toBe(chosen?.taskId);
    expect(input.tasks.some(task => task.id === plan.now?.taskId)).toBe(true);
  });

  it("puts lunch in the first free half hour and keeps the past free", async () => {
    const plan = await buildPlan(student());
    expect(plan.anchors.find((a) => a.kind === "lunch")?.at).toBe(at("2026-11-02", 12, 15));
    for (const slot of plan.slots.filter((s) => Date.parse(s.end) <= Date.parse(student().now))) {
      expect(slot.candidates).toHaveLength(0);
    }
  });

  it("moves the report earlier instead of leaving it for the night", async () => {
    const plan = await buildPlan(student());
    const tasks = plan.slots.flatMap((s) => (s.chosen?.choice === "task" ? [s.chosen] : []));
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => (Date.parse(t.end) - Date.parse(t.start)) / 60000 <= 50)).toBe(true);
    expect(tasks.every((t) => Date.parse(t.end) <= Date.parse(plan.windDown))).toBe(true);
  });

  it("offers no nap when sleep was enough or too late in the day", async () => {
    const rested = await buildPlan(student({ sleep: student().sleep.map((r) => ({ ...r, asleepMinutes: 460 })) }));
    expect(rested.slots.flatMap((s) => s.candidates).some((c) => c.choice === "nap")).toBe(false);
    const late = await buildPlan(student({ now: "2026-11-02T16:20:00+09:00" }));
    expect(late.slots.flatMap((s) => s.candidates).some((c) => c.choice === "nap")).toBe(false);
  });

  it("allows light evening movement without overlapping bedtime preparation", async () => {
    const plan = await buildPlan(student({ now: "2026-11-02T19:10:00+09:00" }));
    const walks = plan.slots.flatMap((s) => s.candidates).filter((c) => c.choice === "walk");
    expect(walks.some((c) => Date.parse(c.start) >= atLocal("2026-11-02", 19 * 60, tz))).toBe(true);
    expect(walks.every((c) => Date.parse(c.end) <= Date.parse(plan.windDown))).toBe(true);
  });

  it("switches to winding down and then to sleep at night", async () => {
    expect((await buildPlan(student({ now: "2026-11-02T23:00:00+09:00" }))).now?.kind).toBe("windDown");
    const night = await buildPlan(student({ now: "2026-11-03T00:40:00+09:00" }));
    expect(night.now).toMatchObject({ kind: "sleep", reason: "明日は7:30に起きるから" });
  });

  it("uses the AI choice when it is one of the candidates", async () => {
    const chooser: SlotChooser = { choose: vi.fn(async (input: ChooserInput) => input.slots.map((s) => ({ slotId: s.id, choice: "walk" as const }))) };
    const plan = await buildPlan(student(), chooser);
    const current = plan.slots.find((s) => s.id === "slot-1245");
    expect(current?.chosen?.choice).toBe("walk");
    expect(current?.chosenBy).toBe("ai");
  });

  it("falls back to the rule when the AI answer is invalid or fails", async () => {
    const invalid: SlotChooser = { choose: async () => [{ slotId: "slot-1245", choice: "task" }, { slotId: "nope", choice: "walk" }] };
    const plan = await buildPlan(student({ tasks: [] }), invalid);
    expect(plan.slots.find((s) => s.id === "slot-1245")?.chosenBy).toBe("rule");
    const failing: SlotChooser = { choose: async () => { throw new Error("down"); } };
    expect((await buildPlan(student(), failing)).now?.kind).toBe("nap");
  });
});

describe("fixture shared with iOS", () => {
  it("matches fixtures/today-response.json", async () => {
    const plan = await buildPlan(student());
    const response: TodayResponse = {
      plan,
      events: events.filter((e) => e.start.startsWith("2026-11-02"))
        .map(({ id, title, start, end, category, fixed }) => ({ id, title, start, end, category, fixed })),
    };
    const path = new URL("../fixtures/today-response.json", import.meta.url);
    const text = JSON.stringify(response, null, 2) + "\n";
    if (process.env.UPDATE_FIXTURES || !existsSync(path)) writeFileSync(path, text);
    expect(readFileSync(path, "utf8")).toBe(text);
  });
});
