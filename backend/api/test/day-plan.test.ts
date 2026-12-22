import { DEFAULT_PLACEMENT_HABIT } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables, MANUAL_OPENINGS } from "../src/call-context";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { busyInterval, type CallKind, type ProfileRow, type TaskWithSteps } from "../src/models";
import { dayInput } from "../src/routes/plan";
import { AI_CONSENT_VERSION } from "../src/routes/profile";
import type { TimePreference } from "../src/time-preferences";

const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "テスト", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
  metric_sources: {}, onboarded_at: null,
};

function task(id: string, title: string, dueAt: string | null, steps: number): TaskWithSteps {
  return {
    id, category_id: null, title, goal: "", due_at: dueAt, load: "normal", status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false,
    fm_task_phases: [], fm_task_steps: Array.from({ length: steps }, (_, position) => ({
      id: `${id.slice(0, 35)}${String(position)}`, task_id: id, title: `${title}の一歩${String(position + 1)}`,
      minutes: 25, position, done_at: null,
    })),
  };
}

const input: DayPlanInput = {
  now: "2026-12-07T09:30:00+09:00",
  timeZone: "Asia/Tokyo",
  profile,
  level: "steady",
  events: [
    { start: "2026-12-07T10:30:00+09:00", end: "2026-12-07T12:00:00+09:00", title: "天体観測ゼミ" },
    { start: "2026-12-07T14:40:00+09:00", end: "2026-12-07T16:10:00+09:00", title: "研究室" },
  ],
  sleep: [
    { date: "2026-12-07", start: "2026-12-07T00:10:00+09:00", end: "2026-12-07T07:30:00+09:00" },
    { date: "2026-12-06", start: "2026-12-06T00:20:00+09:00", end: "2026-12-06T07:40:00+09:00" },
    { date: "2026-12-05", start: "2026-12-05T00:00:00+09:00", end: "2026-12-05T07:30:00+09:00" },
  ],
  tasks: [task("11111111-1111-4111-8111-111111111111", "発表資料", "2026-12-08T18:00:00+09:00", 4)],
};

describe("翌日の作業候補", () => {
  const now = "2026-12-07T21:00:00+09:00";
  const a = task("a", "下書き", null, 2);
  const b = task("b", "資料", null, 1);

  it("翌日の固定予定・作業を置かない時間・合意済みの一歩を避け、翌々日の空きは流用しない", async () => {
    const clock = (time: string) => `2026-12-08T${time}:00+09:00`;
    const future = { through: "2026-12-09", busy: [
      { start: clock("00:00"), end: clock("09:00"), title: "" },
      { start: clock("09:00"), end: clock("10:00"), title: "", noTaskOnly: true },
    ] };
    const agreed = { ...b, planned_at: clock("10:00") };
    const plan = await buildDayPlan({ ...input, tasks: [a, agreed], now, future });
    expect(plan.tomorrowStart).toBe(clock("10:25"));
    expect(plan.blocks.every(block => block.start < Date.parse(clock("00:00")))).toBe(true);
    const full = { through: future.through, busy: [{ start: clock("00:00"), end: "2026-12-09T00:00:00+09:00", title: "", noTaskOnly: true }] };
    expect((await buildDayPlan({ ...input, tasks: [a], now, future: full })).tomorrowStart).toBeUndefined();
  });
});

describe("buildDayPlan", () => {
  const overnight = { start: "2026-12-08T02:00:00+09:00", end: "2026-12-08T03:00:00+09:00", title: "" };

  it("翌日2時の置かない帯で就寝と寝る準備を早めず、同じ時刻の無題のカレンダー予定は考慮する", async () => {
    const morning = { ...input, now: "2026-12-07T08:00:00+09:00", sleep: [] };
    const baseline = await buildDayPlan({ ...morning, events: [] });
    const blocked = await buildDayPlan({ ...morning, events: [busyInterval.parse({ ...overnight, noTaskOnly: true })] });
    expect(baseline).toMatchObject({
      bedtimeAt: "2026-12-08T00:00:00+09:00", windDownAt: "2026-12-07T23:00:00+09:00",
    });
    expect(blocked).toMatchObject({ bedtimeAt: baseline.bedtimeAt, windDownAt: baseline.windDownAt });
    const focus = blocked.blocks.filter((block) => block.kind === "focus");
    expect(focus.length).toBeGreaterThan(0);
    for (const block of focus) {
      expect(block.end <= Date.parse(overnight.start) || block.start >= Date.parse(overnight.end)).toBe(true);
    }
    const calendar = await buildDayPlan({ ...morning, events: [overnight] });
    expect(calendar).toMatchObject({
      bedtimeAt: "2026-12-07T17:15:00+09:00", windDownAt: "2026-12-07T16:15:00+09:00",
    });
  });

  it("深夜が作業時間のときも、2時から3時の置かない帯を避けてタスクを置く", async () => {
    const late = {
      ...input, now: overnight.start, sleep: [],
      profile: { ...profile, wake_minutes: 14 * 60, bedtime_minutes: 6 * 60 + 30 },
    };
    const focusStarts = async (events: DayPlanInput["events"]) => (await buildDayPlan({ ...late, events })).blocks
      .filter((block) => block.kind === "focus").map((block) => block.start);
    expect((await focusStarts([]))[0]).toBe(Date.parse(overnight.start));
    expect((await focusStarts([{ ...overnight, noTaskOnly: true }]))[0]).toBe(Date.parse(overnight.end));
  });

  it("予定と重ならない空き時間に 25分の集中を置き、就寝の前に終える", async () => {
    const plan = await buildDayPlan(input);
    const focus = plan.blocks.filter((block) => block.kind === "focus");
    expect(focus.length).toBeGreaterThan(0);
    for (const block of focus) {
      expect(block.end - block.start).toBe(25 * 60_000);
      expect(block.start).toBeGreaterThanOrEqual(Date.parse(input.now));
      expect(block.end).toBeLessThanOrEqual(Date.parse(plan.windDownAt));
      for (const event of input.events) {
        expect(block.end <= Date.parse(event.start) || block.start >= Date.parse(event.end)).toBe(true);
      }
    }
  });

  it("通話に案と締切を渡し、未設定のゴールは載せない", async () => {
    const plan = await buildDayPlan(input);
    const variables = buildCallVariables({
      kind: "morning", now: input.now, timeZone: input.timeZone, profile, plan, tasks: input.tasks,
      categories: ["Lab"], recentSummaries: ["レポートは水曜に出す"], memories: [], localMemories: ["移動は30分"], taskWeights: [],
    });
    expect(variables.opening_line).not.toContain("発表資料");
    expect(variables.proposed_plan).toBe("次は09:30 発表資料「発表資料の一歩1」（25分）");
    expect(variables.open_tasks).toContain("残り4個、次は「発表資料の一歩1」");
    expect([variables.open_tasks, variables.task_weights, variables.task_kinds].join(" ")).not.toMatch(/\d+分|所要時間|見積|何分|倍率/u);
    expect(variables.open_tasks).not.toContain("ゴール未設定");
    expect(variables.schedule).toBe("10:30-12:00 / 14:40-16:10");
    expect(variables.memory).toContain("レポートは水曜に出す");
    expect(variables.memory).toContain("移動は30分");
  });

  it("質問がなければ、作業や予定の有無にかかわらず聞き役で始まる", async () => {
    const plan = await buildDayPlan(input);
    const line = (kind: "morning" | "evening" | "checkin" | "manual", tasks: DayPlanInput["tasks"]) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan: tasks.length > 0 ? plan : { ...plan, blocks: [] }, currentWindow: plan.currentWindow, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => 0).opening_line;
    for (const kind of ["morning", "evening", "checkin"] as const) {
      expect(line(kind, input.tasks)).toBe("テストさん、聞いてるで。");
      expect(line(kind, [])).toBe("テストさん、聞いてるで。");
    }
    expect(line("manual", input.tasks)).toBe("テストさん、聞いてるで。");
  });

  it("本人からかけた通話の第一声には、重複しない短い挨拶が6つある", () => {
    expect(MANUAL_OPENINGS).toHaveLength(6);
    expect(new Set(MANUAL_OPENINGS).size).toBe(MANUAL_OPENINGS.length);
    for (const candidate of MANUAL_OPENINGS) {
      expect(candidate).toMatch(/^[^。！？!?]+。$/u);
      expect(candidate).not.toMatch(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20e3]/u);
      expect(candidate).not.toMatch(/です|ます|でしょう/);
      expect(candidate.match(/\{name\}/g)).toHaveLength(1);
    }
  });

  it("本人からかけた通話は乱数で第一声を選び、候補に合わせて名前を入れる", async () => {
    const plan = await buildDayPlan(input);
    const line = (value: number, displayName: string) => buildCallVariables({
      kind: "manual", now: input.now, timeZone: input.timeZone, profile: { ...profile, display_name: displayName },
      plan, tasks: input.tasks, categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => value).opening_line;

    for (const value of [0, 1, NaN, -0.1]) {
      expect(line(value, "")).toBe("聞いてるで。");
    }
    expect(line(1 - Number.EPSILON, "")).toBe(MANUAL_OPENINGS.at(-1)?.replace("{name}", ""));
    for (const [index, candidate] of MANUAL_OPENINGS.entries()) {
      const value = (index + 0.5) / MANUAL_OPENINGS.length;
      const withName = line(value, "テスト");
      const withoutName = line(value, "");
      expect(withName).toBe(candidate.replace("{name}", "テストさん、"));
      expect(withoutName).toBe(candidate.replace("{name}", ""));
      const greeting = withoutName.match(/^(?:もしもし|はいはーい|おっ)、/)?.[0] ?? "";
      expect(withName).toContain(`${greeting}テストさん、`);
      expect(withName).not.toMatch(/^、|、、/);
      expect(withoutName).not.toMatch(/^、|、、/);
    }
  });
});

const normal = task("normal", "資料の整理", null, 0);
const heavy: TaskWithSteps = { ...task("heavy", "原稿の推敲", null, 0), load: "heavy" };

async function checkinFor(day: DayPlanInput) {
  const plan = await buildDayPlan(day);
  const variables = buildCallVariables({
    kind: "checkin", now: day.now, timeZone: day.timeZone, profile: day.profile, plan, currentWindow: plan.currentWindow,
    tasks: day.tasks, categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  });
  return { plan, variables };
}

describe("通話に渡す固定の予定", () => {
  const agreed = { ...profile, ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: input.now };
  const seminar = { start: "2026-12-07T13:00:00+09:00", end: "2026-12-07T14:30:00+09:00", title: "天体観測ゼミ" };

  it.each([
    ["ゼミ", "13:00-14:30 ゼミ"],
    ["", "13:00-14:30"],
    [" \t\r\n　", "13:00-14:30"],
    [" ゼ\r\n\u0000\u0085\u2028\u2029\u202eミ ", "13:00-14:30 ゼミ"],
  ])("名前の改行と制御文字を取り除き、空なら時刻だけにする (%#)", async (title, expected) => {
    const { variables } = await checkinFor({ ...input, profile: agreed, events: [{ ...seminar, title }] });
    expect(variables.schedule).toBe(expected);
  });

  it("作業を置かない時間を除き、翌日の先読みには名前を付けない", async () => {
    const excluded = { ...seminar, title: "作業を置かない時間", noTaskOnly: true };
    const tomorrow = { start: "2026-12-08T04:00:00+09:00", end: "2026-12-08T05:00:00+09:00", title: "翌日の予定" };
    const { variables } = await checkinFor({ ...input, profile: agreed, events: [seminar, excluded, tomorrow] });
    expect(variables.schedule).toBe("13:00-14:30 天体観測ゼミ / 04:00-05:00");
    const only = await checkinFor({ ...input, profile: agreed, events: [excluded] });
    expect(only.variables.schedule).toBe("今日の固定の予定はない");
  });

  it("旧版の同意しかないときは、端末から名前が届いても通話に渡さない", async () => {
    const previous = { ...agreed, ai_consent_version: "ai-v1" };
    const { variables } = await checkinFor({ ...input, profile: previous, events: [seminar] });
    expect(variables.schedule).toBe("13:00-14:30");
    expect(JSON.stringify(variables)).not.toContain(seminar.title);
  });
});

describe("本人が確認した時間帯の向き不向き", () => {
  const at = (clock: string) => Date.parse(`2026-12-07T${clock}:00+09:00`);
  const due = "2026-12-09T18:00:00+09:00";
  const heavy = { ...task("heavy", "原稿の推敲", due, 0), load: "heavy" } satisfies TaskWithSteps;
  const normal = task("normal", "資料の整理", due, 0);
  const light = { ...task("light", "確認", due, 1), load: "light" } satisfies TaskWithSteps;
  const day: DayPlanInput = { ...input, tasks: [heavy, light, normal], score: 60, rest: "usual", future: { through: "2026-12-09", busy: [] } };
  const time = (patch: Partial<TimePreference["context"]> = {}, created_at = input.now): TimePreference => ({
    created_at, context: { startMinute: 540, endMinute: 630, weekdays: null, stance: "avoid", load: "any", ...patch },
  });
  const focus = async (prefs: TimePreference[], changes: Partial<DayPlanInput> = {}) =>
    (await buildDayPlan({ ...day, ...changes, timePreferences: prefs })).blocks.filter(b => b.kind === "focus");

  it("全作業を避ける帯は空きから外し、予定・就寝を動かさず、記憶なしでは元の案に戻る", async () => {
    const plain = await buildDayPlan(day);
    expect(await buildDayPlan({ ...day, timePreferences: [] })).toEqual(plain);
    const { plan, variables } = await checkinFor({ ...day, timePreferences: [time()] });
    expect(plan.currentWindow).toBeUndefined();
    expect(plan.blocks[0]?.start).toBe(at("12:30"));
    expect(plan.events).toEqual(plain.events);
    expect(plan.bedtimeAt).toBe(plain.bedtimeAt);
    expect(variables.condition_note).toContain("本人が進めにくい");
  });

  it.each(["heavy", "light"] as const)("%s だけを避ける。帯の途中で始まる制約にも重ねない", async load => {
    const blocks = await focus([time({ load, startMinute: 580 })], { tasks: [heavy, light], events: [] });
    expect(new Set(blocks.map(b => b.taskId))).toEqual(new Set(["heavy", "light"]));
    expect(blocks.filter(b => b.taskId === load).every(b => b.end <= at("09:40") || b.start >= at("10:30"))).toBe(true);
    const other = load === "light" ? heavy : light;
    const alone = await focus([time({ load, startMinute: 580 })], { tasks: [other], events: [] });
    expect(alone[0]).toMatchObject({ taskId: other.id, start: at("09:30") });
  });

  it("タスクが軽くても重い工程には重い作業の帯を使い、続きの歩を先に置かない", async () => {
    const source = task("phased", "準備", "2026-12-07T19:00:00+09:00", 2);
    const phase = { id: "p", task_id: source.id, phase_key: "a", title: "構成", todo: "", minutes: 25,
      base_minutes: 25, load: "heavy", position: 0, skipped: false } as const;
    const tasks = [{ ...source, load: light.load, fm_task_phases: [phase],
      fm_task_steps: source.fm_task_steps.map(s => ({ ...s, phase_id: s.position ? null : phase.id })) }];
    const blocks = await focus([time({ load: "heavy" })], { tasks });
    expect(blocks.map(b => b.stepId)).toEqual(["phased0", "phased1"]);
    expect(blocks[0]?.start).toBe(at("16:20"));
  });

  it.each([
    { level: "steady", learned: 480, startMinute: 600, clock: "10:00" },
    { level: "good", learned: 480, startMinute: 600, clock: "10:00" },
    { level: "low", learned: 600, startMinute: 570, clock: "09:30" },
    { level: "steady", learned: 600, startMinute: 570, clock: "09:30" },
  ] as const)("実績が $learned 分、余裕が $level でも重い作業は $clock へ寄せる", async ({ level, learned, startMinute, clock }) => {
    const habit = { ...DEFAULT_PLACEMENT_HABIT, times: [{ load: "heavy" as const, startMinute: learned, weight: 0.5 }] };
    const prefs = [time({ load: "heavy", stance: "suits", startMinute, endMinute: startMinute + 25 })];
    const request = { ...day, level, habit, timePreferences: prefs };
    const { plan, variables } = await checkinFor(request);
    expect(plan.blocks.find(b => b.taskId === heavy.id)?.start).toBe(at(clock));
    expect(variables.condition_note).toContain("本人が進めやすいと話していた時間帯に重い作業");
    expect(variables.condition_note).not.toMatch(/作業を前半|作業は後半/u);
    expect(await buildDayPlan(request)).toEqual(plan);
  });

  it.each([["light", light], ["any", normal]] as const)("余裕の目安がなくても %s の向く時間を提案する", async (load, target) => {
    const prefs = [time({ load, stance: "suits", startMinute: 600, endMinute: 625 })];
    const { plan, variables } = await checkinFor({ ...day, level: null, score: null, tasks: [target], timePreferences: prefs });
    expect(plan.blocks[0]?.start).toBe(at("10:00"));
    expect(variables.condition_note).toContain("本人が進めやすい");
  });

  it("本人が避ける時間帯を外した後は余裕による寄せより実績を優先し、休憩と上限は守る", async () => {
    const habit = { ...DEFAULT_PLACEMENT_HABIT, times: [{ load: "heavy" as const, startMinute: 600, weight: 0.5 }] };
    const prefs = [time({ load: "heavy", endMinute: 600 })];
    const plan = await buildDayPlan({ ...day, level: "low", tasks: [heavy], habit, timePreferences: prefs });
    expect(plan.blocks[0]?.start).toBe(at("10:00"));
    expect(plan.decision.limitMinutes).toBe(300);
    expect(plan.pacing.breakMinutes).toBe(10);
    expect(plan.reasonKey).toBe("time_avoid");
  });

  it("固定予定で向く帯に入らないときは寄せたと説明しない", async () => {
    const prefs = [time({ load: "heavy", stance: "suits", startMinute: 630, endMinute: 690 })];
    const { plan, variables } = await checkinFor({ ...day, tasks: [heavy], timePreferences: prefs });
    expect(plan.blocks[0]?.start).toBe(at("09:30"));
    expect(variables.condition_note).not.toContain("本人が進めやすい");
  });

  it("合意済みの一歩だけは好みよりも合意を優先し、端末から届く除外時間は守る", async () => {
    const agreed = { ...task("a", "整理", "2026-12-07T19:00:00+09:00", 2), planned_at: input.now };
    const blocks = await focus([time()], { tasks: [agreed] });
    expect(blocks.map(b => b.start)).toEqual([at("09:30"), at("12:30")]);
    const events = [{ start: input.now, end: "2026-12-07T10:00:00+09:00", noTaskOnly: true, title: "" }];
    expect(await focus([time()], { tasks: [agreed], events })).toEqual([]);
  });

  it.each(["any", "heavy"] as const)("今日必須の分だけ $load の回避を解き、理由を付ける", async load => {
    const urgent = { ...heavy, id: "due", due_at: "2026-12-07T10:00:00+09:00" };
    const prefs = [time({ load, endMinute: 1440 })];
    const { plan, variables } = await checkinFor({ ...day, tasks: [heavy, urgent], timePreferences: prefs });
    expect(plan.decision.blocks.map(b => b.taskId)).toEqual(["due"]);
    expect(plan.reasonKey).toBe("deadline_over_avoid");
    expect(variables.condition_note).toContain("今日必要な作業");
    expect((await focus([time({ load })], { tasks: [heavy] }))[0]?.start).toBe(at("16:20"));
    expect(await focus(prefs, { tasks: [{ ...heavy, due_at: "2026-12-09T09:30:00+09:00" }] })).toEqual([]);
  });

  it("締切までに必要なら、合意済みの続きも回避帯に置き、合意は先に確保する", async () => {
    const due = task("a", "下書き", "2026-12-07T18:00:00+09:00", 3);
    const tasks = [due, { ...task("b", "清書", due.due_at, 2), planned_at: input.now }];
    const blocks = await focus([time({ endMinute: 1440 })], { tasks });
    expect(blocks.map(b => b.stepId)).toEqual(["b0", "a0", "a1", "a2", "b1"]);
  });

  it("残りが50分なら重い作業を向く時間に置いても分数上限を増やさない", async () => {
    const tasks = [...Array.from({ length: 10 }, (_, i) => ({ ...normal, id: "z" + String(i) })), heavy];
    const prefs = [time({ load: "heavy", stance: "suits", startMinute: 600, endMinute: 625 })];
    const blocks = await focus(prefs, { tasks, doneMinutesToday: 250 });
    expect(blocks).toHaveLength(2);
    expect(blocks.find(b => b.taskId === heavy.id)?.start).toBe(at("10:00"));
    expect(blocks.reduce((sum, b) => sum + b.end - b.start, 0)).toBe(50 * 60_000);
  });

  it.each(["suits", "avoid"] as const)("締切の近い2件が同じ枠を必要とするときは %s と連続制限を守る", async stance => {
    const due_at = "2026-12-07T10:30:00+09:00";
    const tasks = [{ ...heavy, id: "a", due_at }, { ...heavy, id: "b", due_at }];
    const events = [{ title: "", start: due_at, end: "2026-12-07T23:59:00+09:00" }];
    const prefs = [time({ stance, load: "heavy", startMinute: stance === "avoid" ? 570 : 600, endMinute: stance === "avoid" ? 600 : 630 })];
    const plan = await buildDayPlan({ ...day, tasks, events, timePreferences: prefs });
    expect(plan.decision.blocks.every(b => b.end <= at("10:25"))).toBe(true);
    expect(plan.decision.blocks.map(b => b.start)).toEqual([at("09:30"), at("10:00")]);
    expect(plan.reasonKey).toBe(stance === "avoid" ? "deadline_over_avoid" : "time_suits_heavy");
  });

  it("合意済みの一歩と締切直前の作業が取り合う最後の空きは合意を守る", async () => {
    const tasks = [{ ...normal, planned_at: input.now }, { ...heavy, due_at: "2026-12-07T10:00:00+09:00" }];
    const events = [{ title: "", start: "2026-12-07T10:00:00+09:00", end: "2026-12-07T23:59:00+09:00" }];
    const blocks = await focus([time()], { tasks, events });
    expect(blocks.map(b => b.taskId)).toEqual([normal.id]);
  });

  it("日をまたぐ帯を開始日の曜日で判定し、深夜を前の計画日に含める", async () => {
    const late = { now: "2026-12-07T15:30:00Z", tasks: [heavy], sleep: [], events: [],
      profile: { ...profile, bedtime_minutes: 390, wake_minutes: 840 } };
    const overnight = (weekday: number) => time({ startMinute: 1320, endMinute: 120, weekdays: [weekday] });
    expect((await focus([overnight(2)], late))[0]?.start).toBe(Date.parse("2026-12-08T02:00:00+09:00"));
    expect((await focus([overnight(3)], late))[0]?.start).toBe(Date.parse(late.now));
  });

  it("端末の入力がUTCでも計画のタイムゾーンの曜日と時刻を使う", async () => {
    const local = { timeZone: "America/New_York", now: "2026-12-07T14:30:00Z", sleep: [], events: [], tasks: [heavy] };
    expect((await focus([time({ weekdays: [2] })], local))[0]?.start).toBe(Date.parse("2026-12-07T15:30:00Z"));
  });

  it("重なる部分だけ新しい方に従い、ほかの重さには古い全作業の回避が残る", async () => {
    const preferred = time({ load: "heavy", stance: "suits", startMinute: 590, endMinute: 615 }, "2026-12-07T01:00:00Z");
    const blocks = await focus([time(), preferred]);
    expect(blocks[0]).toMatchObject({ taskId: heavy.id, start: at("09:50") });
    expect(blocks[1]?.start).toBe(at("12:30"));
    expect((await focus([preferred, time({}, "2026-12-07T02:00:00Z")]))[0]?.start).toBe(at("12:30"));
  });
});

describe("端末で承認した作業の除外時間", () => {
  const start = "2026-12-07T09:30:00+09:00";
  const end = "2026-12-07T10:30:00+09:00";
  const before = { start, end, noTaskOnly: true, title: "" };
  const tasks = [{ ...normal, planned_at: start }];

  async function variables(kind: "morning" | "checkin" | "nudge", blocked: boolean) {
    const events = blocked ? [...input.events, before] : input.events;
    const plan = await buildDayPlan({ ...input, events, tasks });
    return buildCallVariables({
      kind, now: start, timeZone: input.timeZone, profile, plan, currentWindow: plan.currentWindow, tasks,
      categories: [], recentSummaries: [], memories: [], taskWeights: [],
      localMemories: blocked ? ["作業を置かない時間 9:30から60分"] : [],
    });
  }

  it("朝の予定の直前を案から外し、固定の予定の時刻を変えず、解除で戻す", async () => {
    const original = await variables("morning", false);
    expect(original.proposed_plan).toContain("09:30 資料の整理");
    const blocked = await variables("morning", true);
    expect(blocked.proposed_plan).not.toContain("09:30");
    expect(blocked.proposed_plan).not.toContain("資料の整理");
    expect(blocked.open_tasks).toContain("資料の整理");
    expect(blocked.schedule).toBe(original.schedule);
    expect(blocked.memory).toBe("本人の端末の記録: 作業を置かない時間 9:30から60分");
    for (const event of input.events) expect(JSON.stringify(blocked)).not.toContain(event.title);
    expect(await variables("morning", false)).toEqual(original);
  });

  it.each(["checkin", "nudge"] as const)("%s の第一声で今すぐの作業に誘わない", async (kind) => {
    const blocked = await variables(kind, true);
    expect(blocked.opening_line).not.toMatch(/今すぐ|始めてええ|9時30分/u);
    expect(blocked.call_goal).toContain("本人の話を聞く");
    expect(blocked.proposed_plan).not.toContain("09:30");
  });
});

describe("チェックインの第一声", () => {
  const work: TaskWithSteps = { ...heavy, load: "light" };
  const at = (clock: string) => `2026-12-07T${clock}:00+09:00`;

  it.each([
    { label: "固定予定を挟む", events: input.events },
    { label: "昼食を挟む", events: [] },
  ])("$label 場合、後の空きに置いた作業を時刻付きで提案しない", async ({ events }) => {
    const { plan, variables } = await checkinFor({ ...input, rest: "usual", events, tasks: [{ ...heavy, planned_at: at("12:30") }] });
    expect(plan.decision.next).toMatchObject({ kind: "wait", block: { start: Date.parse(at("12:30")) } });
    expect(variables.opening_line).not.toMatch(/12:30|推敲|？/u);
    expect(variables.next_action).toContain("12:30");
  });

  it("いま集中できるときの案も終わりのひと言のために渡す", async () => {
    const { variables } = await checkinFor({ ...input, level: "low", score: 30, tasks: [{ ...normal, load: "light" }] });
    expect(variables.opening_line).not.toMatch(/整理|始め|？/u);
    expect(variables.next_action).toContain("09:30から「資料の整理」");
  });

  it.each([
    { clock: "09:55", kind: "wait" },
    { clock: "09:40", kind: "wait" },
    { clock: "09:35", kind: "start" },
  ])("待機と開始の境界でも次の一歩の時刻はエンジンに合わせる（$clock）", async ({ clock, kind }) => {
    const { plan, variables } = await checkinFor({ ...input, tasks: [{ ...work, planned_at: at(clock) }] });
    expect(plan.decision.next.kind).toBe(kind);
    expect(variables.opening_line).not.toContain("推敲");
    expect(variables.next_action).toContain(clock);
  });
});

describe("通話の案に使う余裕の目安", () => {
  it.each([
    { level: "low", score: 30, tasks: [heavy],
      note: "今日の余裕の目安は低め。余裕の目安や理由も話さず、体調やその原因は断定しない。" },
    { level: "low", score: 30, tasks: [normal],
      note: "今日の余裕の目安は低め。余裕の目安や理由も話さず、体調やその原因は断定しない。" },
    { level: "good", score: 90, tasks: [normal, heavy], note: "今日の余裕の目安は高め。" },
    { level: "good", score: 90, tasks: [heavy], note: "今日の余裕の目安は高め。" },
    { level: "steady", score: 60, tasks: [normal], note: "今日の余裕の目安はいつもどおり。" },
    { level: null, score: null, tasks: [normal], note: "今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。" },
  ] satisfies (Pick<DayPlanInput, "level" | "score" | "tasks"> & { note: string })[])(
    "$note", async ({ level, score, tasks, note }) => {
      const { variables } = await checkinFor({ ...input, level, score, tasks });
      expect(variables.condition_note).toBe(note);
    },
  );
});

describe("通話で決めた開始時刻", () => {
  const english = "22222222-2222-4222-8222-222222222222";
  const agreedAt = (at: string) => ({ ...task(english, "英語のスライド", null, 2), planned_at: at });
  const focusOf = (plan: Awaited<ReturnType<typeof buildDayPlan>>, taskId: string) =>
    plan.blocks.filter((block) => block.kind === "focus" && block.taskId === taskId);

  it("今日の開始時刻を決めたタスクは、その時刻から次の一歩を置き、ほかの一歩と重ねない", async () => {
    const plan = await buildDayPlan({ ...input, tasks: [...input.tasks, agreedAt("2026-12-07T19:00:00+09:00")] });
    const [first] = focusOf(plan, english);
    expect(first?.start).toBe(Date.parse("2026-12-07T19:00:00+09:00"));
    expect(first?.title).toBe("英語のスライドの一歩1");
    const sorted = [...plan.blocks].sort((a, b) => a.start - b.start);
    for (const [index, block] of sorted.entries()) {
      const next = sorted[index + 1];
      if (next) expect(block.end).toBeLessThanOrEqual(next.start);
    }
  });

  it("決めた時刻が予定と重なるときは移動させず衝突を返す", async () => {
    const plan = await buildDayPlan({ ...input, tasks: [agreedAt("2026-12-07T11:00:00+09:00")] });
    expect(focusOf(plan, english)).toEqual([]);
    expect(plan.decision.conflicts).toMatchObject([{ start: Date.parse("2026-12-07T11:00:00+09:00") }]);
  });

  it("合意したそれぞれの行動の後にだけ続きを置き、最初の行動を二重に置かない", async () => {
    const tasks = [
      { ...task(english, "英語のスライド", "2026-12-07T22:30:00+09:00", 4), planned_at: "2026-12-07T19:00:00+09:00" },
      { ...task("math", "演習", "2026-12-07T18:00:00+09:00", 3), planned_at: "2026-12-07T13:00:00+09:00" },
    ];
    const plan = await buildDayPlan({ ...input, tasks: [...tasks, { ...normal, load: "light" }] });
    expect(focusOf(plan, normal.id)[0]?.start).toBe(Date.parse(input.now));
    for (const source of tasks) {
      const focus = focusOf(plan, source.id);
      expect(focus.map((block) => block.stepId)).toEqual(source.fm_task_steps.map((step) => step.id));
      expect(focus[0]?.start).toBe(Date.parse(source.planned_at));
      expect(focus[1]?.start).toBeGreaterThanOrEqual(Date.parse(source.planned_at) + 25 * 60_000);
    }
  });

  it("今日が締切なら合意した一歩を含めて今日必要な分を順に置く", async () => {
    const source = { ...task(english, "英語のスライド", "2026-12-07T22:00:00+09:00", 7), planned_at: "2026-12-07T13:00:00+09:00" };
    const plan = await buildDayPlan({ ...input, tasks: [source], easeToday: true, future: { through: "2026-12-08", busy: [] } });
    const focus = focusOf(plan, english);
    expect(focus.map((block) => block.stepId)).toEqual(source.fm_task_steps.map((step) => step.id));
    expect(focus[0]?.start).toBe(Date.parse(source.planned_at));
    expect(plan.spread?.[0]?.days[0]).toEqual({ date: plan.date, actionCount: 7, minutes: 175 });
  });

  it("合意した時刻から先に一歩が入らない日は、前の空きへ戻さない", async () => {
    const plan = await buildDayPlan({ ...input, tasks: [agreedAt("2026-12-07T23:50:00+09:00")] });
    expect(focusOf(plan, english)).toEqual([]);
  });

  it("前日の開始時刻は、今日の置き方を変えない", async () => {
    const usual = await buildDayPlan({ ...input, tasks: [...input.tasks, task(english, "英語のスライド", null, 2)] });
    const other = await buildDayPlan({ ...input, tasks: [...input.tasks, agreedAt("2026-12-06T19:00:00+09:00")] });
    expect(other.blocks).toEqual(usual.blocks);
  });

  it("翌日の開始に合意したタスクを前倒しせず、今日のほかの行動と休憩をそのまま残す", async () => {
    const today = await buildDayPlan(input);
    const other = await buildDayPlan({ ...input, tasks: [...input.tasks, agreedAt("2026-12-08T19:00:00+09:00")] });
    expect(focusOf(other, english)).toEqual([]);
    expect(other.blocks).toEqual(today.blocks);
    expect(other.nextAction).toEqual(today.nextAction);
  });
});

describe("朝に確かめる休息の案", () => {
  const at = (clock: string) => `2026-12-07T${clock}:00+09:00`;
  const sleep = (asleepMinutes: number) => [{ date: "2026-12-07", start: at("00:00"), end: at("07:30"), asleepMinutes }];
  const low = { ...input, score: 65, axes: { sleep: "low" } } satisfies DayPlanInput;

  it("睡眠の軸が低ければ不足が60分未満でも、予定と昼食の後の20分だけを返す", async () => {
    const plan = await buildDayPlan(low);
    expect(plan.sleepDebtMinutes).toBeLessThan(60);
    expect(plan.proposedRest).toEqual({ start: at("12:30"), end: at("12:50") });
  });

  it("睡眠の記録を省ける。旧版の入力は保ち、印には真偽値だけ受け付ける", () => {
    const day = { now: input.now, events: [] };
    expect(dayInput.parse(day)).toEqual({ ...day, sleep: [] });
    expect(dayInput.parse({ ...day, sleep: sleep(391) }).sleep).toEqual(sleep(391));
    expect(dayInput.safeParse({ ...day, offerRest: 390 }).success).toBe(false);
  });

  it("実測時刻・分数の代わりに端末の印だけで、同じ休息案と就寝前の余白を確保する", async () => {
    const measured = await buildDayPlan({ ...input, sleep: sleep(390) });
    const local = await buildDayPlan({ ...input, sleep: [], offerRest: true });
    expect(local.sleepDebtMinutes).toBe(0);
    expect(local.proposedRest).toBeDefined();
    expect(local.proposedRest).toEqual(measured.proposedRest);
    expect(local.windDownAt).toEqual(measured.windDownAt);
    expect(local.blocks).toEqual(measured.blocks);
  });

  it("受け入れた時間には合意済みの作業も置かず、次の通話の固定予定には載せない", async () => {
    const tasks = [{ ...task("a", "整理", null, 1), planned_at: at("12:30") }];
    const rest = { start: at("12:30"), end: at("12:50"), title: "", noTaskOnly: true };
    const plan = await buildDayPlan({ ...input, events: [...input.events, rest], tasks });
    const focus = plan.blocks.filter((block) => block.kind === "focus");
    expect(focus).toHaveLength(0);
    expect(plan.decision.conflicts).toMatchObject([{ start: Date.parse(rest.start) }]);
    const variables = buildCallVariables({
      kind: "manual", now: input.now, timeZone: input.timeZone, profile, plan, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    expect(variables.schedule).toBe("10:30-12:00 / 14:40-16:10");
  });

  it("不足が60分なら案を出し、昼寝候補に重なる作業と休憩を動かさない", async () => {
    const tasks = [{ ...task("a", "整理", null, 1), planned_at: at("12:30") }];
    const usual = await buildDayPlan({ ...input, tasks, sleep: sleep(391) });
    const short = await buildDayPlan({ ...input, tasks, sleep: sleep(390) });
    expect(usual.sleepDebtMinutes).toBe(59);
    expect(usual).not.toHaveProperty("proposedRest");
    expect(short.sleepDebtMinutes).toBe(60);
    expect(short.blocks).toEqual(usual.blocks);
    expect(short.proposedRest).toEqual({ start: at("13:05"), end: at("13:25") });
  });

  it("通常や抑える印・回復の低さだけの日は提案せず、睡眠の印は総合点がなくても使う", async () => {
    for (const day of [input, { ...input, easeToday: true }, { ...input, score: 50, axes: { recovery: "low" } },
      { ...low, rest: "usual" }] satisfies DayPlanInput[]) {
      expect(await buildDayPlan(day)).not.toHaveProperty("proposedRest");
    }
  });

  it("総合点のない旧版も保存済みの睡眠の印で休息を提案する", async () => {
    expect((await buildDayPlan({ ...low, score: null })).proposedRest).toBeDefined();
  });

  it("過去と置かない帯を避け、最終開始時刻の15:30を含めて、それより後は提案しない", async () => {
    const day = { ...low, tasks: [], events: [{ start: at("12:00"), end: at("15:30"), title: "", noTaskOnly: true }] };
    expect((await buildDayPlan(day)).proposedRest).toEqual({ start: at("15:30"), end: at("15:50") });
    expect(await buildDayPlan({ ...day, now: at("15:31") })).not.toHaveProperty("proposedRest");
  });

  it("作業に休息の相談を足さず、健康の値や理由を渡さない", async () => {
    const plan = await buildDayPlan({ ...low, sleep: sleep(333) });
    const variables = (kind: CallKind) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan, tasks: input.tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    const work = variables("evening").proposed_plan;
    expect(work).toMatch(/^次は/u);
    expect(work).not.toMatch(/休息|333|117|睡眠|寝不足|体調|昨夜|心拍|点数/u);
    for (const kind of ["morning", "checkin", "manual", "nudge"] as const) {
      expect(variables(kind).proposed_plan).toBe(work);
      expect(variables(kind).call_goal).not.toMatch(/相談|休息|合意/u);
    }
  });
});
