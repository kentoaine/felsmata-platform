import { TASK_KIND_TABLE, estimateTask } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables, type CallContextInput } from "../src/call-context";
import type { CurrentWeight } from "../src/call-weight";
import { taskWeightsText } from "../src/task-kind-text";
import { usualPacing } from "./usual-pacing";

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
      date: "2026-12-07", level: "steady", blocks: [], events: [], sleepDebtMinutes: 0,
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", pacing: usualPacing,
    },
    tasks: [], categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights,
  };
  return buildCallVariables(input);
}

describe("通話の変数: 類型と進め方", () => {
  it("task_kinds は1行1類型で、固定の分と1単位あたりの分と既定の量での合計を式で渡す", () => {
    const lines = variables([]).task_kinds.split("\n");
    expect(lines).toHaveLength(TASK_KIND_TABLE.length);
    expect(lines[0]).toBe(
      "スライド作成(単位: 枚): 固定30分+1枚あたり8分(20枚なら、工程ごとに5分単位に丸めて合計190分)。聞くこと: "
      + "スライドは全部で何枚くらいになりそうですか? / 話す内容はもう固まっていますか、それとも構成から考えますか? / 図やグラフを新しく作る枚数はどのくらいですか?",
    );
  });

  it("既定の量での合計は見積もりの計算と一致する", () => {
    const lines = variables([]).task_kinds.split("\n");
    for (const [index, spec] of TASK_KIND_TABLE.entries()) {
      const total = estimateTask(spec, null, []).totalMinutes;
      expect(lines[index]).toContain(`(${String(spec.defaultQuantity)}${spec.unit}なら、工程ごとに5分単位に丸めて合計${String(total)}分)`);
      expect(lines[index]).toMatch(/^.+\(単位: .+\): 固定[0-9.]+分\+1.+あたり[0-9.]+分\(/);
    }
  });

  it("字数のように1単位あたりの分が小さい類型は、1000単位あたりで渡し、量と単位が連結して読めない", () => {
    const report = variables([]).task_kinds.split("\n").find((line) => line.startsWith("レポート"));
    expect(report).toContain("固定75分+1000字あたり105分(2000字なら、工程ごとに5分単位に丸めて合計285分)");
    expect(report).not.toContain("11000字");
    expect(report).not.toContain("21000字");
  });

  it("task_weights は本人の進め方を工程の名前で渡し、無ければ「まだない」", () => {
    expect(variables([]).task_weights).toBe("まだない");
    const weights: CurrentWeight[] = [
      { kind: "slides", phase_key: "outline", multiplier: 1, skip: true },
      { kind: "report", phase_key: "draft", multiplier: 0.75, skip: false },
      { kind: "slides", phase_key: "*", multiplier: 1.5, skip: false },
      { kind: "slides", phase_key: "@actuals", multiplier: 1.2, skip: false },
      { kind: "cooking", phase_key: "boil", multiplier: 2, skip: false },
    ];
    expect(variables(weights).task_weights).toBe("スライド作成: 構成を決める=省略 / レポート: 下書きを書く=×0.75 / スライド作成: 全体=×1.5");
  });

  it("実績の補正は通話の所要時間にだけ使い、進め方の変更としては抽出しない", () => {
    const weights: CurrentWeight[] = [
      { kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call" },
      { kind: "slides", phase_key: "@actuals", multiplier: 2, skip: false, source: "actuals" },
      { kind: "report", phase_key: "*", multiplier: 0.5, skip: false, source: "call" },
    ];
    expect(variables(weights).task_weights).toBe("スライド作成: 素材を集める=省略 / スライド作成: 所要時間に×2（進め方も反映した合計は20枚で330分） / レポート: 全体=×0.5");
    expect(taskWeightsText(weights, true)).toBe("slides/material=省略 / report/*=×0.5");
  });
});

describe("通話の変数: 取りかかりの電話", () => {
  const base = variables([]);
  const input = (tasks: { title: string; planned_at: string | null }[]): CallContextInput => ({
    kind: "nudge", now, timeZone: "Asia/Tokyo",
    profile: {
      user_id: "00000000-0000-4000-8000-000000000003", display_name: "", life_context: "",
      bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
      metric_sources: {}, onboarded_at: null,
    },
    plan: {
      date: "2026-12-07", level: "steady", blocks: [], events: [], sleepDebtMinutes: 0,
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", pacing: usualPacing,
    },
    tasks: tasks.map((task, index) => ({
      id: `00000000-0000-4000-8000-00000000001${String(index)}`, category_id: null, title: task.title, goal: "", due_at: null,
      planned_at: task.planned_at, load: "normal", status: "open", source: "call", created_at: now, completed_at: null,
      decompose_failed: false, fm_task_steps: [], fm_task_phases: [],
    })),
    categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  });

  it("いちばん近くに始めると決めたタスクの名前と時刻で切り出し、今日の日付も渡す", () => {
    const result = buildCallVariables(input([
      { title: "英語のスライドを作る", planned_at: "2026-12-07T00:25:00Z" },
      { title: "数学の課題", planned_at: "2026-12-07T00:00:00Z" },
      { title: "明日の発表", planned_at: "2026-12-08T00:25:00Z" },
    ]));
    expect(result.opening_line).toBe("09:25から「英語のスライドを作る」やるって決めてたやろ。いまから25分だけ一緒に始めよか？");
    expect(result.call_goal).toContain("合意した時刻");
    expect(result.today_local).toBe("2026-12-07（月）");
    expect(base.today_local).toBe("2026-12-07（月）");
  });

  it("近くに決めた時刻のタスクがなければ、名前を出さずに切り出す", () => {
    expect(buildCallVariables(input([{ title: "数学の課題", planned_at: null }])).opening_line)
      .toBe("決めてた時間過ぎてるで。いまから25分だけ始めよか？");
  });

  it("合意した開始は現地の今日の0時から、すでに過ぎた時刻も締切とは別に出す", () => {
    const context = input([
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

  it("場所や時間帯の向き不向きがあるときは固定の第一声で作業を勧めない", () => {
    const context = input([{ title: "原稿", planned_at: "2026-12-07T00:25:00Z" }]);
    const memory = { id: crypto.randomUUID(), created_at: now, expires_at: null, kind: "long" } as const;
    context.memories = [{ ...memory, body: "家では進まない", context_kind: "place",
      context: { place: "home", stance: "avoid", load: "any" } }];
    expect(buildCallVariables(context).opening_line).not.toMatch(/始め|25分|原稿/u);
    context.memories = [{ ...memory, body: "朝は苦手", context_kind: "time",
      context: { startMinute: 240, endMinute: 720, weekdays: null, stance: "avoid", load: "any" } }];
    expect(buildCallVariables({ ...context, kind: "checkin" }).opening_line).not.toContain("25分");
    expect(buildCallVariables(context).open_tasks).toContain("原稿（12/7 09:25 から");
  });
});
