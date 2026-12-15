import { describe, expect, it } from "vitest";
import { buildCallVariables, MANUAL_OPENINGS } from "../src/call-context";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { busyInterval, type ProfileRow, type TaskWithSteps } from "../src/models";
import { usualPacing } from "./usual-pacing";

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
    { start: "2026-12-07T10:30:00+09:00", end: "2026-12-07T12:00:00+09:00", title: "ゼミ" },
    { start: "2026-12-07T14:40:00+09:00", end: "2026-12-07T16:10:00+09:00", title: "研究室" },
  ],
  sleep: [
    { date: "2026-12-07", start: "2026-12-07T00:10:00+09:00", end: "2026-12-07T07:30:00+09:00" },
    { date: "2026-12-06", start: "2026-12-06T00:20:00+09:00", end: "2026-12-06T07:40:00+09:00" },
    { date: "2026-12-05", start: "2026-12-05T00:00:00+09:00", end: "2026-12-05T07:30:00+09:00" },
  ],
  tasks: [task("11111111-1111-4111-8111-111111111111", "発表資料", "2026-12-08T18:00:00+09:00", 4)],
};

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

  it("通話に渡す値に、案と締切とゴール未設定が入る", async () => {
    const plan = await buildDayPlan(input);
    const variables = buildCallVariables({
      kind: "morning", now: input.now, timeZone: input.timeZone, profile, plan, tasks: input.tasks,
      categories: ["Lab"], recentSummaries: ["レポートは水曜に出す"], memories: [], localMemories: ["移動は30分"], taskWeights: [],
    });
    expect(variables.opening_line).toContain("発表資料");
    expect(variables.proposed_plan).toContain("25分");
    expect(variables.open_tasks).toContain("ゴール未設定");
    expect(variables.schedule).toBe("10:30-12:00 / 14:40-16:10");
    expect(variables.memory).toContain("レポートは水曜に出す");
    expect(variables.memory).toContain("移動は30分");
  });

  it("最初のひとことは、通話の種類ごとに関西弁で始まる", async () => {
    const plan = await buildDayPlan(input);
    const line = (kind: "morning" | "evening" | "checkin" | "manual", tasks: TaskWithSteps[]) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan: tasks.length > 0 ? plan : { ...plan, blocks: [] }, currentWindow: plan.currentWindow, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => 0).opening_line;
    expect(line("morning", input.tasks)).toMatch(/^テストさん、おはよう。今日は\d{2}:\d{2}に「発表資料」から始める案を作ったで。聞いてくれる？$/);
    expect(line("morning", [])).toBe("テストさん、おはよう。今日の予定を見て案を作ったで。聞いてくれる？");
    expect(line("evening", input.tasks)).toBe("テストさん、おつかれさん。今日の分を一緒に確かめて、明日どこに置くか決めよか。");
    expect(line("checkin", input.tasks)).toMatch(/^テストさん、いまちょっと空いてるやん。\d{2}:\d{2}に「発表資料」を25分だけやらへん？$/);
    expect(line("checkin", [])).toBe("テストさん、いまちょっと空いてるやん。1つだけ進めへん？");
    expect(line("manual", input.tasks)).toBe("テストさん、どないしたん？");
  });

  it("本人からかけた通話の第一声には、重複しない気さくな問いかけが6つある", () => {
    expect(MANUAL_OPENINGS).toHaveLength(6);
    expect(new Set(MANUAL_OPENINGS).size).toBe(MANUAL_OPENINGS.length);
    for (const candidate of MANUAL_OPENINGS) {
      expect(candidate).toMatch(/^[^。！？!?]+？$/u);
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
      expect(line(value, "")).toBe("どないしたん？");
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

describe("チェックインの第一声", () => {
  it.each([
    { label: "固定予定を挟む", events: input.events },
    { label: "昼食を挟む", events: [] },
  ])("$label 場合、後の空きに置いた重い作業を時刻付きで提案しない", async ({ events }) => {
    const { plan, variables } = await checkinFor({ ...input, events, level: "low", score: 30, tasks: [heavy] });
    const first = plan.blocks.find((block) => block.kind === "focus");
    expect(first?.start).toBeGreaterThanOrEqual(Date.parse("2026-12-07T12:00:00+09:00"));
    expect(variables.opening_line).toBe("テストさん、いまちょっと空いてるやん。1つだけ進めへん？");
  });

  it("いまの空きに集中が収まるときは時刻と作業名で誘う", async () => {
    const { variables } = await checkinFor({ ...input, level: "low", score: 30, tasks: [normal] });
    expect(variables.opening_line).toBe("テストさん、いまちょっと空いてるやん。09:30に「資料の整理」を25分だけやらへん？");
  });

  it("いまの空きの後半に寄せた集中も時刻付きで誘う", async () => {
    const events = [{ start: "2026-12-07T10:30:00+09:00", end: "2026-12-07T23:59:00+09:00", title: "予定" }];
    const { variables } = await checkinFor({ ...input, events, level: "low", score: 30, tasks: [heavy] });
    expect(variables.opening_line).toBe("テストさん、いまちょっと空いてるやん。09:55に「原稿の推敲」を25分だけやらへん？");
  });

  it.each([
    { at: "09:30", invitation: "1つだけ進めへん？" },
    { at: "11:29", invitation: "1つだけ進めへん？" },
    { at: "11:30", invitation: "12:00に「原稿の推敲」を25分だけやらへん？" },
  ])("夕方まで空いていても、正午に寄せた集中の時刻を伝えるのは30分前から（$at）", ({ at, invitation }) => {
    const noon = Date.parse("2026-12-07T12:00:00+09:00");
    const variables = buildCallVariables({
      kind: "checkin", now: `2026-12-07T${at}:00+09:00`, timeZone: input.timeZone, profile,
      currentWindow: { start: Date.parse(input.now), end: Date.parse("2026-12-07T17:00:00+09:00") },
      plan: {
        date: "2026-12-07", level: "low", hasConditionToday: true, reasonKey: "low_heavy_later", events: [],
        blocks: [{ kind: "focus", taskId: heavy.id, title: heavy.title, start: noon, end: noon + 25 * 60_000 }],
        windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", sleepDebtMinutes: 0,
        pacing: usualPacing,
      },
      tasks: [heavy], categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    expect(variables.opening_line).toBe(`テストさん、いまちょっと空いてるやん。${invitation}`);
  });
});

describe("通話で伝える余裕の目安", () => {
  it.each([
    { level: "low", score: 30, tasks: [heavy],
      note: "今日の余裕の目安は低め。休憩を長めに取り、重い作業は後半に置く案にしてある（締切が48時間以内のものは動かしていない）。あくまで目安として伝え、体調やその原因は断定しない。" },
    { level: "low", score: 30, tasks: [normal],
      note: "今日の余裕の目安は低め。休憩を長めに取りながら進める案にしてある。あくまで目安として伝え、体調やその原因は断定しない。" },
    { level: "good", score: 90, tasks: [normal, heavy], note: "今日の余裕の目安は高め。重い作業を前半に寄せる案にしてある。" },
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

  it("決めた時刻が予定と重なるときは、その後の最初の空き（ゼミと昼食のあと）に置く", async () => {
    const plan = await buildDayPlan({ ...input, tasks: [agreedAt("2026-12-07T11:00:00+09:00")] });
    expect(focusOf(plan, english)[0]?.start).toBe(Date.parse("2026-12-07T12:30:00+09:00"));
  });

  it("別の日に決めた開始時刻は、今日の置き方を変えない", async () => {
    const usual = await buildDayPlan({ ...input, tasks: [...input.tasks, task(english, "英語のスライド", null, 2)] });
    const other = await buildDayPlan({ ...input, tasks: [...input.tasks, agreedAt("2026-12-08T19:00:00+09:00")] });
    expect(other.blocks).toEqual(usual.blocks);
  });
});
