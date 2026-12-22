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
  it("15類型の質問から所要時間の式と分数を外し、量・ゴールの手がかりは残す", () => {
    const text = variables([]).task_kinds;
    const lines = text.split("\n");
    expect(lines).toHaveLength(TASK_KIND_TABLE.length);
    for (const [index, spec] of TASK_KIND_TABLE.entries()) {
      expect(lines[index]).toContain(spec.label);
      expect(lines[index]).toContain("聞くこと");
      if (spec.unit !== "分") expect(lines[index]).toContain(spec.unit);
    }
    expect(text).toContain("スライドは全部で何枚");
    expect(text).toContain("持ち込みできる資料はありますか?");
    expect(text).toContain("編集する動画は何本ですか? 仕上がりの長さはどのくらいですか?");
    expect(text).toContain("何字");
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

  it("いちばん近くに始めると決めたタスクの名前と時刻で切り出し、今日の日付も渡す", async () => {
    const result = buildCallVariables(await input([
      { title: "英語のスライドを作る", planned_at: "2026-12-07T00:25:00Z" },
      { title: "数学の課題", planned_at: "2026-12-07T00:00:00Z" },
      { title: "次の約束", planned_at: "2026-12-07T00:38:00Z" },
      { title: "明日の発表", planned_at: "2026-12-08T00:25:00Z" },
    ]));
    expect(result.opening_line).toBe("09:25から「英語のスライドを作る」やるって決めてたやろ。次の1個、一緒に始めよか？");
    expect(result.call_goal).toContain("合意した時刻");
    expect(result.today_local).toBe("2026-12-07（月）");
    expect(base.today_local).toBe("2026-12-07（月）");
  });

  it("近くに決めた時刻のタスクがなければ、名前を出さずに切り出す", async () => {
    expect(buildCallVariables(await input([{ title: "数学の課題", planned_at: null }])).opening_line)
      .toBe("次に作業できる時間を一緒に決めよか？");
  });

  it("寝る準備までに置けない約束は衝突に残し、開始を勧めない", async () => {
    const context = await input([{ title: "原稿", planned_at: "2026-12-07T22:35:00+09:00" }], "2026-12-07T22:40:00+09:00");
    const result = buildCallVariables({ ...context, now: "2026-12-07T22:40:00+09:00" });
    expect(context.plan.decision.conflicts).toHaveLength(1);
    expect(result.opening_line).toContain("次に作業できる時間");
    expect(result.call_goal).toContain("いまの作業は提案せず");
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

  it("場所や時間帯の向き不向きがあるときは固定の第一声で作業を勧めない", async () => {
    const context = await input([{ title: "原稿", planned_at: "2026-12-07T00:25:00Z" }]);
    const memory = { id: crypto.randomUUID(), created_at: now, expires_at: null, kind: "long" } as const;
    context.memories = [{ ...memory, body: "家では進まない", context_kind: "place",
      context: { place: "home", stance: "avoid", load: "any" } }];
    expect(buildCallVariables(context).opening_line).toContain("「原稿」");
    expect(buildCallVariables(context).opening_line).not.toMatch(/始め|25分/u);
    context.memories = [{ ...memory, body: "朝は苦手", context_kind: "time",
      context: { startMinute: 240, endMinute: 720, weekdays: null, stance: "avoid", load: "any" } }];
    expect(buildCallVariables(context).opening_line).toContain("「原稿」");
    expect(buildCallVariables({ ...context, kind: "checkin" }).opening_line).not.toContain("25分");
    expect(buildCallVariables(context).open_tasks).toContain("原稿（12/7 09:25 から");
  });
});
