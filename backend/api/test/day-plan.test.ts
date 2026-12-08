import { describe, expect, it } from "vitest";
import { buildCallVariables } from "../src/call-context";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import type { ProfileRow, TaskWithSteps } from "../src/models";

const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "テスト", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
  metric_sources: {}, onboarded_at: null,
};

function task(id: string, title: string, dueAt: string | null, steps: number): TaskWithSteps {
  return {
    id, category_id: null, title, goal: "", due_at: dueAt, load: "normal", status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null,
    fm_task_steps: Array.from({ length: steps }, (_, position) => ({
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
      categories: ["Lab"], recentSummaries: ["レポートは水曜に出す"], memories: [], localMemories: ["移動は30分"],
    });
    expect(variables.opening_line).toContain("発表資料");
    expect(variables.proposed_plan).toContain("25分");
    expect(variables.open_tasks).toContain("ゴール未設定");
    expect(variables.schedule).toContain("10:30-12:00 ゼミ");
    expect(variables.memory).toContain("レポートは水曜に出す");
    expect(variables.memory).toContain("移動は30分");
  });

  it("最初のひとことは、通話の種類ごとに関西弁で始まる", async () => {
    const plan = await buildDayPlan(input);
    const line = (kind: "morning" | "evening" | "checkin" | "manual", tasks: TaskWithSteps[]) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan: tasks.length > 0 ? plan : { ...plan, blocks: [] }, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [],
    }).opening_line;
    expect(line("morning", input.tasks)).toMatch(/^テストさん、おはよう。今日は\d{2}:\d{2}に「発表資料」から始める案を作ったで。聞いてくれる？$/);
    expect(line("morning", [])).toBe("テストさん、おはよう。今日の予定を見て案を作ったで。聞いてくれる？");
    expect(line("evening", input.tasks)).toBe("テストさん、おつかれさん。今日の分を一緒に確かめて、明日どこに置くか決めよか。");
    expect(line("checkin", input.tasks)).toMatch(/^テストさん、いまちょっと空いてるやん。\d{2}:\d{2}に「発表資料」を25分だけやらへん？$/);
    expect(line("checkin", [])).toBe("テストさん、いまちょっと空いてるやん。1つだけ進めへん？");
    expect(line("manual", input.tasks)).toBe("テストさん、どないしたん？");
  });
});
