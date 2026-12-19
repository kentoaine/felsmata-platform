import { DEFAULT_PLACEMENT_HABIT } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables } from "../src/call-context";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import type { ProfileRow, TaskWithSteps } from "../src/models";
import { memoryColumns } from "../src/memory-context";
import { placeBandsFor, placeTimeline, type PlacePreference } from "../src/place-preferences";
import { dayInput } from "../src/routes/plan";
import { AI_CONSENT_VERSION } from "../src/routes/profile";

const at = (clock: string) => `2026-12-21T${clock}:00+09:00`;
const ms = (clock: string) => Date.parse(at(clock));

const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000021", display_name: "架空", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
  metric_sources: {}, onboarded_at: null,
};
const agreed = { ...profile, ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: at("07:00") };

function task(id: string, title: string, load: TaskWithSteps["load"], steps: string[], dueAt: string | null = null): TaskWithSteps {
  return {
    id, category_id: null, title, goal: "", due_at: dueAt, load, status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false,
    fm_task_phases: [], fm_task_steps: steps.map((step, position) => ({
      id: `${id}-${String(position)}`, task_id: id, title: step, minutes: 25, position, done_at: null,
    })),
  };
}

const slides = task("slides", "発表資料", "heavy", ["見出しを3つ", "図を1枚", "本文を1段落"], "2026-12-24T18:00:00+09:00");
const mail = task("mail", "連絡", "light", ["返信を2件"]);

/** 架空の月曜。講義、研究室、駅前の用事、帰宅。 */
const events: DayPlanInput["events"] = [
  { start: at("09:00"), end: at("10:30"), title: "講義", place: { kind: "work", name: "講義棟" } },
  { start: at("14:00"), end: at("16:00"), title: "研究室ミーティング", place: { kind: "work", name: "研究室" } },
  { start: at("18:00"), end: at("18:30"), title: "駅前の用事", place: { kind: "away", name: "駅前" } },
];
const places: DayPlanInput["places"] = [
  { start: at("07:30"), end: at("08:40"), kind: "home" },
  { start: at("10:30"), end: at("14:00"), kind: "other", name: "図書館" },
  { start: at("16:00"), end: at("17:40"), kind: "work", name: "研究室" },
  { start: at("19:00"), end: "2026-12-22T00:00:00+09:00", kind: "home" },
];
const remembered = (context: PlacePreference["context"], created_at = "2026-12-10T00:00:00+09:00"): PlacePreference =>
  ({ context, created_at });
/** 「家では勉強できないが、図書館ならできる」 */
const memories = [
  remembered({ place: "home", stance: "avoid", load: "heavy" }),
  remembered({ place: "other", name: "図書館", stance: "suits", load: "heavy" }),
];

const day: DayPlanInput = {
  now: at("10:30"), timeZone: "Asia/Tokyo", profile, level: "steady", score: 60,
  events: events.map(({ start, end, title }) => ({ start, end, title })), sleep: [], tasks: [slides, mail],
};
const located: DayPlanInput = { ...day, events, places, placePreferences: memories };

function focus(plan: Awaited<ReturnType<typeof buildDayPlan>>) {
  return plan.blocks.filter(block => block.kind === "focus").map(({ start, taskId, title, where }) => ({
    at: new Date(start).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }),
    taskId, title, where,
  }));
}

describe("計画の入力で場所を受け取る", () => {
  it("場所の種類と短い名前だけを受け付け、座標らしい値は拒む", () => {
    const base = { now: at("10:30"), events: [] };
    expect(dayInput.safeParse({ ...base, events, places }).success).toBe(true);
    expect(dayInput.safeParse(base).success).toBe(true);
    const withCoordinates = { ...base, places: [{ start: at("10:30"), end: at("12:00"), kind: "home", latitude: 35.6, longitude: 139.7 }] };
    expect(dayInput.safeParse(withCoordinates).success).toBe(false);
    for (const name of ["35.6812,139.7671", "1-2-3", "本町3丁目", "図書館‮"]) {
      expect(dayInput.safeParse({ ...base, places: [{ start: at("10:30"), end: at("12:00"), kind: "other", name }] }).success).toBe(false);
    }
    expect(dayInput.safeParse({ ...base, places: [{ start: at("12:00"), end: at("10:30"), kind: "home" }] }).success).toBe(false);
  });
});

describe("場所の記憶の名前", () => {
  it("名前は任意で、これまでの種類だけの記憶も読める。座標らしい名前は読まない", () => {
    const place = (context: Record<string, unknown>) => memoryColumns.safeParse({ context_kind: "place", context }).success;
    expect(place({ place: "home", stance: "avoid", load: "heavy" })).toBe(true);
    expect(place({ place: "other", name: "図書館", stance: "suits", load: "heavy" })).toBe(true);
    expect(place({ place: "other", name: "35.68,139.76", stance: "suits", load: "heavy" })).toBe(false);
  });
});

describe("空き時間の場所", () => {
  it("端末の滞在を優先し、同じ場所の予定にはさまれた3時間以内の空きだけを補う", () => {
    const lecture = (start: string, end: string, name = "講義棟") => ({ start: at(start), end: at(end), title: "", place: { kind: "work" as const, name } });
    expect(placeTimeline([lecture("09:00", "10:30"), lecture("12:00", "13:00")])).toEqual([
      { start: ms("10:30"), end: ms("12:00"), kind: "work", name: "講義棟" },
    ]);
    expect(placeTimeline([lecture("09:00", "10:30"), lecture("13:31", "15:00")])).toEqual([]);
    expect(placeTimeline([lecture("09:00", "10:30"), lecture("12:00", "13:00", "研究室")])).toEqual([]);
    expect(placeTimeline([lecture("09:00", "10:30"), lecture("12:00", "13:00")], [
      { start: at("11:00"), end: at("11:30"), kind: "other", name: "カフェ" },
    ])).toEqual([
      { start: ms("10:30"), end: ms("11:00"), kind: "work", name: "講義棟" },
      { start: ms("11:00"), end: ms("11:30"), kind: "other", name: "カフェ" },
      { start: ms("11:30"), end: ms("12:00"), kind: "work", name: "講義棟" },
    ]);
  });

  it("名前で指した記憶を種類の記憶より、新しい記憶を古い記憶より優先する", () => {
    const span = { start: ms("10:30"), end: ms("12:00"), kind: "other" as const, name: "図書館" };
    const kindOnly = remembered({ place: "other", stance: "avoid", load: "any" }, "2026-12-15T00:00:00+09:00");
    const named = remembered({ place: "away", name: "図書館", stance: "suits", load: "heavy" }, "2026-12-01T00:00:00+09:00");
    const bands = placeBandsFor([span], [kindOnly, named]);
    expect(bands.heavy).toEqual({ suits: [{ start: span.start, end: span.end }], avoid: [] });
    expect(bands.light).toEqual({ suits: [], avoid: [{ start: span.start, end: span.end }] });
    const newer = remembered({ place: "away", name: " 図書館 ", stance: "avoid", load: "heavy" }, "2026-12-20T00:00:00+09:00");
    expect(placeBandsFor([span], [named, newer]).heavy.avoid).toHaveLength(1);
  });
});

describe("場所の記憶を効かせた配置", () => {
  it("場所が届かない古い端末では、場所の記憶があってもいまと同じ案になる", async () => {
    const plain = await buildDayPlan(day);
    expect(await buildDayPlan({ ...day, placePreferences: memories })).toEqual(plain);
    expect(await buildDayPlan({ ...day, events, places })).toEqual({
      ...plain,
      events,
      blocks: plain.blocks.map(block => {
        const where = places.find(p => Date.parse(p.start) <= block.start && block.start < Date.parse(p.end));
        return block.kind === "focus" && where ? { ...block, where: { kind: where.kind, ...(where.name ? { name: where.name } : {}), reason: "location" } } : block;
      }),
    });
  });

  it("架空の1日: 場所なしでは家で重い作業から始め、場所ありでは家で軽い作業、図書館で重い作業にする", async () => {
    const morning = { ...day, now: at("07:30") };
    expect(focus(await buildDayPlan(morning))).toEqual([
      { at: "07:45", taskId: "slides", title: "見出しを3つ", where: undefined },
      { at: "08:35", taskId: "slides", title: "図を1枚", where: undefined },
      { at: "10:30", taskId: "mail", title: "返信を2件", where: undefined },
    ]);
    const plan = await buildDayPlan({ ...morning, events, places, placePreferences: memories });
    expect(plan.reasonKey).toBe("place_suits_heavy");
    expect(focus(plan)).toEqual([
      { at: "07:45", taskId: "mail", title: "返信を2件", where: { kind: "home", reason: "location" } },
      { at: "10:30", taskId: "slides", title: "見出しを3つ", where: { kind: "other", name: "図書館", reason: "memory_suits" } },
      { at: "11:00", taskId: "slides", title: "図を1枚", where: { kind: "other", name: "図書館", reason: "memory_suits" } },
    ]);
  });

  it("帰宅後は家で重い作業を置かず、軽い作業だけにする", async () => {
    const night = { ...day, now: at("19:00") };
    expect(focus(await buildDayPlan(night)).map(block => block.taskId)).toEqual(["slides", "slides", "mail"]);
    const plan = await buildDayPlan({ ...night, events, places, placePreferences: memories });
    expect(plan.reasonKey).toBe("place_avoid");
    expect(focus(plan)).toEqual([{ at: "19:00", taskId: "mail", title: "返信を2件", where: { kind: "home", reason: "location" } }]);
  });

  it("向く場所の空きを先に使い、通話では「時刻 場所で 行動」と言える", async () => {
    const plan = await buildDayPlan({ ...located, profile: agreed });
    expect(focus(plan)[0]).toEqual({ at: "10:30", taskId: "slides", title: "見出しを3つ", where: { kind: "other", name: "図書館", reason: "memory_suits" } });
    expect(plan.reasonKey).toBe("place_suits_heavy");
    const variables = buildCallVariables({
      kind: "morning", now: located.now, timeZone: located.timeZone, profile: agreed, plan, tasks: located.tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    expect(variables.proposed_plan).toMatch(/^今日は\d個の案。次は10:30 図書館で 発表資料「見出しを3つ」/u);
    expect(variables.schedule).toBe("09:00-10:30 講義（講義棟） / 14:00-16:00 研究室ミーティング（研究室） / 18:00-18:30 駅前の用事（駅前）");
    expect(variables.condition_note).toContain("本人が進めやすいと話していた場所の空きに重い作業を寄せる案にしてある。");
  });

  it("同意が無いときは本人が付けた場所の名前を通話に渡さず、種類だけを言う", async () => {
    const plan = await buildDayPlan({ ...located, places: [{ start: at("10:30"), end: at("14:00"), kind: "work", name: "図書館" }],
      placePreferences: [remembered({ place: "work", stance: "suits", load: "heavy" })] });
    const variables = buildCallVariables({
      kind: "morning", now: located.now, timeZone: located.timeZone, profile, plan, tasks: located.tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    expect(variables.proposed_plan).toContain("10:30 学校・職場で 発表資料「見出しを3つ」");
    expect(JSON.stringify(variables)).not.toMatch(/図書館|講義棟|駅前/u);
    expect(variables.schedule).toBe("09:00-10:30（学校・職場） / 14:00-16:00（学校・職場） / 18:00-18:30（出先）");
  });

  it("向かない場所しか空いていなくても、締切が近い作業は落とさず理由を付ける", async () => {
    const due = { ...slides, due_at: at("23:30") };
    const night = { ...located, now: at("19:00"), tasks: [due] };
    const plan = await buildDayPlan(night);
    const [first] = focus(plan);
    expect(first).toMatchObject({ taskId: "slides", where: { kind: "home", reason: "deadline_over_avoid" } });
    expect(plan.reasonKey).toBe("deadline_over_avoid");
    const relaxed = await buildDayPlan({ ...night, tasks: [{ ...due, due_at: "2026-12-28T18:00:00+09:00" }] });
    expect(focus(relaxed)).toEqual([]);
    expect(relaxed.reasonKey).toBe("place_avoid");
  });
});

describe("場所ごとの実績を配置に返す", () => {
  const habit = {
    ...DEFAULT_PLACEMENT_HABIT,
    places: [
      { place: "other:図書館", stance: "suits" as const, done: 7, total: 8 },
      { place: "home", stance: "avoid" as const, done: 3, total: 8 },
    ],
  };
  const morning = { ...day, now: at("07:30"), events, places, habit };
  const call = (plan: Awaited<ReturnType<typeof buildDayPlan>>) => buildCallVariables({
    kind: "morning", now: morning.now, timeZone: morning.timeZone, profile: agreed, plan, tasks: morning.tasks,
    categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  });

  it("記憶が無くても、やれた割合の高い場所に寄せ、低い場所では重い作業だけを避ける", async () => {
    const plan = await buildDayPlan(morning);
    expect(focus(plan)).toEqual([
      { at: "07:45", taskId: "mail", title: "返信を2件", where: { kind: "home", reason: "location" } },
      { at: "10:30", taskId: "slides", title: "見出しを3つ", where: { kind: "other", name: "図書館", reason: "record_suits" } },
      { at: "11:00", taskId: "slides", title: "図を1枚", where: { kind: "other", name: "図書館", reason: "record_suits" } },
    ]);
    expect(call(plan).condition_note).toContain("これまでの記録でよく進んでいた場所の空きに重い作業を寄せる案にしてある。");
  });

  it("本人の記憶が当たる場所では、実績からの推測より記憶を使う", async () => {
    const atHome = remembered({ place: "home", stance: "suits", load: "heavy" }, "2026-12-19T00:00:00+09:00");
    const plan = await buildDayPlan({ ...morning, placePreferences: [atHome] });
    expect(focus(plan)[0]).toEqual({ at: "07:45", taskId: "slides", title: "見出しを3つ", where: { kind: "home", reason: "memory_suits" } });
    expect(focus(plan).find(block => block.where?.kind === "other")?.where?.reason).toBe("record_suits");
  });

  it("場所が届かない日は実績の傾向があっても、いまと同じ案になる", async () => {
    const plain = await buildDayPlan({ ...day, now: at("07:30") });
    expect(await buildDayPlan({ ...day, now: at("07:30"), habit })).toEqual(plain);
  });
});
