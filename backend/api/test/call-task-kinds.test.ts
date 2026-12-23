import { TASK_KIND_TABLE } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables, type CallContextInput } from "../src/call-context";
import { buildDayPlan } from "../src/day-plan";
import type { CurrentWeight } from "../src/call-weight";
import { hasCountUnit, spokenCounts, taskKindsForExtraction, taskWeightsText } from "../src/task-kind-text";
import { emptyDecision, usualPacing } from "./usual-pacing";

const now = "2026-12-07T09:30:00+09:00";

function variables(taskWeights: CurrentWeight[]) {
  const input: CallContextInput = {
    kind: "manual", now, timeZone: "Asia/Tokyo",
    profile: {
      user_id: "00000000-0000-4000-8000-000000000003", display_name: "", life_context: "",
      bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
      metric_sources: {}, onboarded_at: null,
    },
    plan: {
      date: "2026-12-07", level: "steady", blocks: [], actionCount: 0, nextAction: null, events: [], sleepDebtMinutes: 0,
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", decision: emptyDecision, pacing: usualPacing,
    },
    tasks: [], categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights,
  };
  return buildCallVariables(input);
}

describe("通話の変数: 類型と進め方", () => {
  it("類型名と量の単位を残し、追加の質問や所要時間を渡さない", () => {
    const text = variables([]).task_kinds;
    const lines = text.split("\n");
    expect(lines).toHaveLength(TASK_KIND_TABLE.length);
    for (const [index, spec] of TASK_KIND_TABLE.entries()) {
      expect(lines[index]).toContain(spec.label);
      if (spec.unit !== "分") expect(lines[index]).toContain(spec.unit);
    }
    expect(text).not.toMatch(/聞くこと|何枚|何字|[?？]/u);
    expect(text).not.toMatch(/固定|何分|\d+分|合計|所要時間|単位: 分|見積/u);
  });

  it("通話の抽出には全類型のキーと工程名を渡し、持ち込み資料は省略できる", () => {
    const lines = taskKindsForExtraction().split("\n");
    expect(lines).toHaveLength(TASK_KIND_TABLE.length);
    for (const [index, spec] of TASK_KIND_TABLE.entries()) {
      expect(lines[index]).toContain(`${spec.kind}=${spec.label}`);
      for (const phase of spec.phases) expect(lines[index]).toContain(`${phase.key}=${phase.name}`);
    }
    expect(taskWeightsText([{ kind: "exam", phase_key: "sheet", multiplier: 1, skip: true }], true)).toBe("exam/sheet=省略");
  });

  it.each([
    ["lab_report", "2ページ"], ["seminar", "二枚"], ["progress", "2枚"], ["youtube", "2本"], ["reel", "二本"],
  ] as const)("%s の量は単位が合うときだけ読み取る", (kind, amount) => {
    const item = { kind, quantity: 2, actionCount: null };
    expect(hasCountUnit(kind)).toBe(true);
    expect(spokenCounts(`2時間で${amount}`)(item).quantity).toBe(2);
    expect(spokenCounts("2時間")(item).quantity).toBeNull();
  });

  it("task_weights は本人の進め方を工程の名前で渡し、無ければ「まだない」", () => {
    expect(variables([]).task_weights).toBe("まだない");
    const weights: CurrentWeight[] = [
      { kind: "slides", phase_key: "material", multiplier: 1, skip: true },
      { kind: "report", phase_key: "draft", multiplier: 0.75, skip: false },
      { kind: "slides", phase_key: "*", multiplier: 1.5, skip: false },
      { kind: "slides", phase_key: "@actuals", multiplier: 1.2, skip: false },
      { kind: "cooking", phase_key: "boil", multiplier: 2, skip: false },
    ];
    expect(variables(weights).task_weights).toBe("スライド作成: 素材を集める=省略");
  });

  it("実績と旧倍率は通話にも抽出の文脈にも含めない", () => {
    const weights: CurrentWeight[] = [
      { kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call" },
      { kind: "slides", phase_key: "@actuals", multiplier: 2, skip: false, source: "actuals" },
      { kind: "report", phase_key: "*", multiplier: 0.5, skip: false, source: "call" },
    ];
    expect(variables(weights).task_weights).toBe("スライド作成: 素材を集める=省略");
    expect(taskWeightsText(weights, true)).toBe("slides/material=省略");
  });
});

describe("通話の変数: 取りかかりの電話", () => {
  const base = variables([]);
  async function input(tasks: { title: string; planned_at: string | null }[], at = now): Promise<CallContextInput> {
    const context: Omit<CallContextInput, "plan"> = {
      kind: "nudge", now: at, timeZone: "Asia/Tokyo",
      profile: {
        user_id: "00000000-0000-4000-8000-000000000003", display_name: "", life_context: "",
        bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
        metric_sources: {}, onboarded_at: null,
      },
      tasks: tasks.map((task, index) => ({
        id: `00000000-0000-4000-8000-00000000001${String(index)}`, category_id: null, title: task.title, goal: "", due_at: null,
        planned_at: task.planned_at, load: "normal", status: "open", source: "call", created_at: now, completed_at: null,
        decompose_failed: false, fm_task_steps: [], fm_task_phases: [],
      })),
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    };
    const plan = await buildDayPlan({ ...context, events: [], sleep: [] });
    return { ...context, plan };
  }

  it("次の一歩と、始めるかどうかの二択から入り、過ぎた約束について問い詰めない", async () => {
    const result = buildCallVariables(await input([
      { title: "英語のスライドを作る", planned_at: "2026-12-07T00:25:00Z" },
      { title: "数学の課題", planned_at: "2026-12-07T00:00:00Z" },
      { title: "次の約束", planned_at: "2026-12-07T00:38:00Z" },
      { title: "明日の発表", planned_at: "2026-12-08T00:25:00Z" },
    ]));
    expect(result.opening_line).toBe("「英語のスライドを作る」を25分だけ、いま始める？");
    expect(result.open_tasks).toContain("英語のスライドを作る（12/7 09:25 から");
    expect(result.call_goal).toContain("1つだけ確かめる");
    expect(JSON.parse(result.question_options)).toEqual([
      { label: "いま始める", outcome: "「英語のスライドを作る」をいまから25分。" }, { label: "今はしない", outcome: "計画はそのまま。" },
    ]);
    expect(result.today_local).toBe("2026-12-07（月）");
    expect(base.today_local).toBe("2026-12-07（月）");
  });

  it("決めた時刻がなくても、計画の次の行動を勧める", async () => {
    expect(buildCallVariables(await input([{ title: "数学の課題", planned_at: null }])).opening_line)
      .toBe("「数学の課題」を25分だけ、いま始める？");
  });

  it("寝る準備までに置けない約束は衝突に残し、開始を勧めない", async () => {
    const context = await input([{ title: "原稿", planned_at: "2026-12-07T22:35:00+09:00" }], "2026-12-07T22:40:00+09:00");
    const result = buildCallVariables({ ...context, now: "2026-12-07T22:40:00+09:00" });
    expect(context.plan.decision.conflicts).toHaveLength(1);
    expect(result.opening_line).not.toMatch(/原稿|いつ|？/u);
    expect(result.next_action).not.toContain("原稿");
  });

  it("合意した開始は現地の今日の0時から、すでに過ぎた時刻も締切とは別に出す", async () => {
    const context = await input([
      { title: "前日", planned_at: "2026-12-15T14:59:00Z" },
      { title: "今日", planned_at: "2026-12-15T15:00:00Z" },
      { title: "翌日", planned_at: "2026-12-17T05:00:00Z" },
      { title: "未定", planned_at: null },
    ]);
    context.now = "2026-12-16T02:00:00+09:00";
    context.tasks = context.tasks.map(task => ({ ...task, due_at: "2026-12-19T10:00:00+09:00" }));
    const { open_tasks } = buildCallVariables(context);
    expect(open_tasks).toContain("前日（締切 12/19");
    expect(open_tasks).toContain("今日（12/16 00:00 から、締切 12/19");
    expect(open_tasks).toContain("翌日（12/17 14:00 から、締切 12/19");
    expect(open_tasks).toContain("未定（締切 12/19");
  });

  it("計画が休憩や空きなしを選んだときは、作業を勧めず聞き役になる", async () => {
    const context = await input([{ title: "原稿", planned_at: null }]);
    context.plan.decision.next = { kind: "rest", until: Date.parse(now) + 900_000 };
    const result = buildCallVariables(context);
    expect(result.opening_line).not.toMatch(/原稿|始め|？/u);
    expect(result.question_text).toBe("なし");
  });

  it("締切が近ければ残り時間を先に伝え、ほかの種類の電話では作業を切り出さない", async () => {
    const context = await input([{ title: "原稿", planned_at: null }]);
    const { next } = context.plan.decision;
    if (!("block" in next)) throw new Error("次の行動がない");
    next.block.reasons = [{ kind: "due_soon", dueAt: Date.parse(now) + 4 * 3_600_000 }];
    expect(buildCallVariables(context).opening_line).toBe("締切まであと4時間。「原稿」を25分だけ、いま始める？");
    for (const kind of ["morning", "evening", "checkin"] as const) {
      expect(buildCallVariables({ ...context, kind }).opening_line).not.toContain("原稿");
    }
  });
});
