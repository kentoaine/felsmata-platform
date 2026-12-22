import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PLACEMENT_HABIT } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildCallVariables, MANUAL_OPENINGS, type CallContextInput } from "../src/call-context";
import { chooseCallReason } from "../src/call-reason";
import { taskActions } from "../src/task-actions";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { eveningCandidates } from "../src/evening";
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

describe("通話の用件と第一声", () => {
  const now = "2026-12-07T16:00:00+09:00";
  const planned_at = "2026-12-06T19:00:00+09:00";
  const source = task("a", "星図の下書き", "2026-12-09T18:00:00+09:00", 5);
  const agreement = { taskId: source.id, title: source.title, plannedAt: Date.parse(planned_at), finished: false };
  const focus = { plannedMinutes: 25, actualMinutes: 40 };
  async function example(tasks = [source], through = "2026-12-09") {
    const plan = await buildDayPlan({ ...input, now, tasks, events: [], future: { through, busy: [
      { start: "2026-12-08T10:05:00+09:00", end: "2026-12-09T19:00:00+09:00", noTaskOnly: true, title: "" },
    ] }, doneMinutesToday: 200 });
    const vars: CallContextInput = {
      kind: "morning", profile, now, timeZone: input.timeZone, plan, tasks, categories: [], recentSummaries: [],
      memories: [], localMemories: [], taskWeights: [],
    };
    const open = tasks.map(task => ({ task, actions: taskActions(task) }));
    return (options: Pick<CallContextInput, "agreements" | "tomorrowStart"> = {}) => {
      const context = { ...vars, ...options };
      const { opening_line, call_goal } = buildCallVariables(context);
      expect(opening_line).toMatch(/^[^。！？!?]+。[^。！？!?]+？$/u);
      expect(call_goal).toContain(opening_line.split("。")[0]);
      return { reason: chooseCallReason(context, open, plan.blocks), line: opening_line };
    };
  }

  it("約束の結果を不足より優先し、実働ゼロと記録なしを区別する", async () => {
    const call = await example([{ ...source, planned_at }]);
    const result = call({ agreements: [{ ...agreement, focus }] });
    expect(result.reason).toMatchObject({ kind: "result", taskId: "a", plannedMinutes: 25, actualMinutes: 40 });
    expect(result.line).toBe("昨日19時の「星図の下書き」は25分の予定で、集中の記録は40分やったで。今日16時から25分、始めてええ？");
    expect(call({ agreements: [{ ...agreement, focus: { ...focus, actualMinutes: 0 } }] }).line).toContain("集中の記録は0分");
    const missing = call({ agreements: [agreement] });
    expect(missing.reason.kind).toBe("shortage");
    expect(missing.line).not.toMatch(/未着手|手つかず|やってない|記録|どっち/u);
    expect(call({ agreements: null }).reason.kind).toBe("shortage");
    const shortage = call();
    expect(shortage.reason).toMatchObject({ kind: "shortage", taskId: "a", daysUntilDue: 2, remainingMinutes: 125, shortageMinutes: 54 });
    expect(shortage.line).toBe("「星図の下書き」は締切まであと2日、残り2時間5分ぶんのうち54分が空きに入らへんで。今日16時から25分、始めてええ？");
  });

  it("完了した約束を再提案せず、30分の端数は半、1分未満はゼロと区別する", async () => {
    const call = await example([]);
    const finished = (actualMinutes: number) => call({ agreements: [{ ...agreement, finished: true, focus: { ...focus, actualMinutes } }] });
    expect(finished(90).line).toBe("昨日19時の「星図の下書き」は25分の予定で、集中の記録は1時間半やったで。この作業、思ってたより重かった？");
    expect(finished(0.1).line).toContain("集中の記録は1分未満");
    expect(call({ agreements: [agreement] }).reason.kind).toBe("empty");
  });

  it("締切までの予定が不明なら不足を断定せず、確認した二枠があるときだけ二択にする", async () => {
    const call = await example([source], "2026-12-08");
    expect(call().reason).toMatchObject({ kind: "today", taskId: "a", today: { start: Date.parse(now), minutes: 25 } });
    expect(call().line).toBe("「星図の下書き」は締切まであと2日、残り2時間5分ぶんやで。今日16時から25分、始めてええ？");
    expect(call({ tomorrowStart: "2026-12-08T09:00:00+09:00" }).line).toContain("今日16時から25分か、明日9時から25分か、どっちにする？");
    expect(call({ tomorrowStart: "2026-12-09T19:00:00+09:00" }).line).toBe(call().line);
    const empty = (await example([]))();
    expect(empty.reason.kind).toBe("empty");
    expect(empty.line).toBe("締切のあるタスクはまだないで。今日中に済ませる用事で、カレンダーにないもんはある？");
  });

  it("長い題名は20文字までの区切りで止め、体調に触れる題名を読まない", async () => {
    const read = async (title: string) => (await example([{ ...source, title }]))().line;
    expect(await read("星図の凡例を描き直す、冬の星座と春の星座の色を決めて印刷する")).toContain("「星図の凡例を描き直す」");
    expect(await read("星".repeat(21))).toContain(`「${"星".repeat(20)}」`);
    expect(await read("体調と心拍の記録")).not.toMatch(/体調|心拍/u);
  });

  it("エージェントは最初の用件を引き継ぎ、進まなかった理由は選択式で、中身と量は別々に聞く", () => {
    const prompt = readFileSync(join(import.meta.dirname, "../../agent/system-prompt.md"), "utf8");
    expect(prompt).toContain("途中でもその 1 件に沿って話す");
    expect(prompt).toContain("対象のタスク・予定・時刻を名指しする");
    expect(prompt).toContain("量が多かった、最初の一歩が分からんかった、場所が合わんかった");
    expect(prompt).toContain("中身と量は別々に聞く");
    expect(prompt).not.toMatch(/ゴール未設定|何ができたら終わり|どこまでできたら一区切り/u);
  });
});

describe("通話で相談するタスクの不足情報", () => {
  const due = "2026-12-08T18:00:00+09:00";
  const urgent = task("a", "下書き", due, 1);
  const missing = task("b", "整理", null, 1);
  const known = { ...urgent, estimate_minutes: 25, quantity: 5, kind: "slides" };

  async function variables(tasks: TaskWithSteps[], kind: CallKind, style?: "one_only" | "reduce") {
    const { taskQuestions, currentWindow, ...plan } = await buildDayPlan({ ...input, tasks });
    return buildCallVariables({
      kind, style, now: input.now, timeZone: input.timeZone, profile, plan, currentWindow, taskQuestions, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => 0);
  }

  it.each(["morning", "manual"] as const)("%s は今日の案を先に出して対象をひとつだけ確かめる", async kind => {
    const result = await variables([missing, urgent], kind);
    expect(result.call_goal).toContain("「下書き」");
    expect(result.call_goal).toContain("このタスクは今日1個の案。次の1個は「下書きの一歩1」を09:30から。今日はこの数でいけそう？");
    expect(result.call_goal.match(/？/gu)).toHaveLength(1);
    expect(result.call_goal).not.toMatch(/整理|ゴール|何する|どないする|睡眠|天気/u);
    expect(result.open_tasks).not.toContain("ゴール未設定");
    expect(result.deadline_risk).toBe("締切が迫っているものはない");
    const prompt = readFileSync(join(import.meta.dirname, "../../agent/system-prompt.md"), "utf8");
    const fields = [...prompt.matchAll(/\{\{(\w+)\}\}/gu)].map(match => match[1]);
    expect(new Set(Object.keys(result))).toEqual(new Set([...fields, "opening_line"]));
    expect(result.call_goal).toEqual((await variables([urgent, missing], kind)).call_goal);
    if (kind === "manual") expect(result.call_goal).toContain("本人の用件を優先");
  });

  it("1件に絞った通話と全体の案で、このタスクの今日の個数を言い分ける", async () => {
    const source = task("a", "下書き", due, 4);
    expect((await variables([source], "morning")).call_goal).toContain("このタスクは今日4個の案");
    const single = await variables([source], "morning", "one_only");
    expect(single.call_goal).toContain("このタスクは今日1個の案");
    expect(single.open_tasks).toContain("残り4個");
    const noSlot = await variables([{ ...source, due_at: "2026-12-07T09:35:00+09:00" }], "morning");
    expect(noSlot.call_goal).toContain("今日はこのタスクを置いていない");
    expect(noSlot.call_goal).not.toContain("今日はこの数でいけそう");
  });

  it.each(["checkin", "nudge", "evening"] as const)("%s は用件以外に不足情報の相談を追加しない", async kind => {
    const result = await variables([urgent, missing], kind);
    expect(result.call_goal).not.toMatch(/未確認なら|全体で|今日はこの数/u);
    expect(result.call_goal).not.toContain("？");
    expect(result.call_goal).toContain("今回の用件は一つ。「下書き」は締切まであと1日、残り25分やで。開始候補は今日9時30分から25分。");
  });

  it("未入力の量・締切・分解を区別し、過去の見積もりで個数や量の確認を変えない", async () => {
    expect((await variables([{ ...known, quantity: null }], "morning")).call_goal).toContain("全体で20枚");
    expect((await variables([missing], "morning")).call_goal).toContain("今日中の締切");
    const failed = { ...known, decompose_failed: true };
    expect((await variables([failed], "morning")).call_goal).toContain("最初の行動をもう一段分けよか");
    expect((await variables([known], "morning")).call_goal).toContain("次の1個");
    expect((await variables([{ ...known, quantity: null, estimate_source: "stated" }], "morning")).call_goal).toContain("全体で20枚");
  });

  it("今日の案を絞るときは別のタスクを持ち出さず、完了・受信箱・全歩終了を除く", async () => {
    expect((await variables([known, missing], "morning", "one_only")).call_goal).not.toContain("整理");
    const tasks: TaskWithSteps[] = [
      { ...urgent, status: "done" }, { ...missing, status: "inbox" },
      { ...urgent, id: "c", fm_task_steps: urgent.fm_task_steps.map(step => ({ ...step, done_at: input.now })) },
    ];
    expect((await variables(tasks, "manual")).call_goal).toBe((await variables([], "manual")).call_goal);
  });
});

describe("夜に一緒に置き直す作業", () => {
  const now = "2026-12-07T21:00:00+09:00";
  const at = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
  const stopped = (id: string, start = -60) => ({
    step_id: id + "0", started_at: at(start), ended_at: at(start + 5), completed: false,
  });
  const missed = (id: string, start = -45) => ({ step_id: id + "0", placed_at: at(start), agreed: true, planned_minutes: 25 });
  const row = (id: string) => ({ id, fm_placements: [missed(id)], fm_focus_sessions: [stopped(id)] });
  const a = task("a", "下書き", null, 2);
  const b = task("b", "資料", null, 1);
  const c = task("c", "確認", at(30), 1);
  const tasks = [a, b, c];
  const rows = [row("b"), row("a"), { ...row("c"), fm_focus_sessions: [] }];

  it("同じ作業は1件にまとめ、締切・中断・新しさ・ID順で最大2件。未着手なら残りの数と次の行動を使う", () => {
    const result = eveningCandidates(tasks, rows, now);
    expect(result).toMatchObject([{ id: "c", stopped: false, remainingActions: 1, nextAction: "確認の一歩1", suggestBreakdown: true }, { id: "a", stopped: true }]);
    expect(eveningCandidates([...tasks].reverse(), [...rows].reverse(), now)).toEqual(result);
    const newer = { ...row("b"), fm_focus_sessions: [stopped("b", -30)] };
    expect(eveningCandidates(tasks, [row("a"), newer], now).map(t => t.id)).toEqual(["b", "a"]);
    const second = { ...row("b"), fm_focus_sessions: [] };
    expect(eveningCandidates(tasks, [second, row("a")], now).map(t => t.id)).toEqual(["a", "b"]);
  });

  it("提案だけでは未着手にせず、合意した5分が過ぎたら見直しの候補にする", () => {
    const choose = (agreed: boolean, planned_minutes: number) => eveningCandidates([a], [{
      id: a.id, fm_placements: [{ ...missed("a", -6), agreed, planned_minutes }], fm_focus_sessions: [],
    }], now);
    expect(choose(false, 5)).toEqual([]);
    expect(choose(true, 5)).toMatchObject([{ id: a.id, suggestBreakdown: true }]);
    expect(choose(true, 25)).toMatchObject([{ id: a.id, suggestBreakdown: undefined }]);
  });

  it("締切超過だけでは選ばず、合意の開始を過ぎた時点で選ぶ", () => {
    const overdue = { ...a, due_at: at(-50) };
    const choose = (starts: number[]) => eveningCandidates([overdue], [{
      id: "a", fm_placements: starts.map(t => missed("a", t)), fm_focus_sessions: [],
    }], now);
    expect(choose([])).toEqual([]);
    expect(choose([0, 10])).toEqual([]);
    expect(choose([-1])).toMatchObject([{ id: "a", stopped: false, suggestBreakdown: undefined }]);
  });

  it("完了した歩・作業、取り下げた歩、受信箱、すでに次の時刻を決めた作業は除く", () => {
    for (const change of [
      { status: "done" }, { status: "inbox" }, { completed_at: at(-5) }, { planned_at: at(5) }, { planned_at: now },
      { fm_task_steps: a.fm_task_steps.slice(1) },
      { fm_task_steps: a.fm_task_steps.map(s => s.position === 0 ? { ...s, done_at: at(-10) } : s) },
    ] as const) expect(eveningCandidates([{ ...a, ...change }], rows, now)).toEqual([]);
  });

  it("進行中・再開済み・完走・開始だけの同期・未来の実績は中断扱いにしない", () => {
    const latest = stopped("a", -15);
    for (const update of [{ ended_at: null }, { ended_at: at(10) }, { completed: true }, { ended_at: latest.started_at }]) {
      const history = { ...row("a"), fm_focus_sessions: [{ ...latest, ...update }, stopped("a")] };
      expect(eveningCandidates(tasks, [history], now)).toEqual([]);
    }
    expect(eveningCandidates(tasks, [{ id: "a", fm_placements: [], fm_focus_sessions: [stopped("a", 5)] }], now)).toEqual([]);
    const abandoned = { ...row("a"), fm_placements: [], fm_focus_sessions: [{ ...latest, end_reason: "abandoned" }] };
    expect(eveningCandidates(tasks, [abandoned], now)).toEqual([]);
    const withoutStep = { ...row("a"), fm_placements: [], fm_focus_sessions: [{ ...latest, step_id: null }] };
    expect(eveningCandidates(tasks, [withoutStep], now)).toMatchObject([{ id: "a", stopped: true }]);
  });

  it("後から終えたのが別の歩なら中断は残し、同じ歩を終えたなら外す", () => {
    const done = { ...stopped("a", -10), completed: true };
    const history = (step_id: string | null) => [{ ...row("a"), fm_focus_sessions: [stopped("a"), { ...done, step_id }] }];
    expect(eveningCandidates(tasks, history("a1"), now)).toMatchObject([{ id: "a", stopped: true }]);
    expect(eveningCandidates(tasks, history("a0"), now)).toEqual([]);
    expect(eveningCandidates(tasks, history(null), now)).toEqual([]);
  });

  it("夜だけ予備を含めて2件を渡し、話題と理由は1つ。決めつけず合意を待つ", async () => {
    const tasks = [{ ...a, load: "light" as const }, b, { ...c, due_at: null }];
    const plan = await buildDayPlan({ ...input, tasks, now });
    const variables = (kind: CallKind, eveningTasks = eveningCandidates(tasks, rows.filter(r => r.id !== "b"), now)) => buildCallVariables({
      kind, now, timeZone: input.timeZone, profile, plan, tasks, eveningTasks, style: "one_only",
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => 0);
    const result = variables("evening");
    expect(result.deadline_risk).toBe("締切が迫っているものはない");
    expect(result.opening_line).toContain("「下書き」");
    expect(result.call_goal).toContain("「下書き」の続き（残り2個、次は「下書きの一歩1」）、予備は「確認」（残り1個、次は「確認の一歩1」）");
    expect(result.call_goal).not.toMatch(/「資料」|なんで|なぜ|どうして|できなかった|やり残し|怠|失敗|サボ|反省|未達|責め/u);
    expect(result.call_goal.match(/？/gu)).toHaveLength(1);
    expect(result.call_goal).toContain("空きが不明なので推測せず");
    expect(result.call_goal).toMatch(/先頭の1件だけ.*理由.*一度だけ.*深追いしない.*明日の開始時刻.*小さな一歩.*本人が合意した時刻だけ.*就寝/u);
    for (const kind of ["morning", "manual", "checkin", "nudge"] as const) {
      expect(variables(kind)).toEqual(variables(kind, []));
    }
  });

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
    expect(variables.opening_line).toContain("発表資料");
    expect(variables.proposed_plan).toContain("今日は4個の案。次は");
    expect(variables.open_tasks).toContain("残り4個、次は「発表資料の一歩1」");
    expect([variables.proposed_plan, variables.open_tasks, variables.task_weights, variables.task_kinds].join(" ")).not.toMatch(/\d+分|所要時間|見積|何分|倍率/u);
    expect(variables.open_tasks).not.toContain("ゴール未設定");
    expect(variables.schedule).toBe("10:30-12:00 / 14:40-16:10");
    expect(variables.memory).toContain("レポートは水曜に出す");
    expect(variables.memory).toContain("移動は30分");
  });

  it("最初のひとことは、通話の種類ごとに関西弁で始まる", async () => {
    const plan = await buildDayPlan(input);
    const line = (kind: "morning" | "evening" | "checkin" | "manual", tasks: DayPlanInput["tasks"]) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan: tasks.length > 0 ? plan : { ...plan, blocks: [] }, currentWindow: plan.currentWindow, tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    }, () => 0).opening_line;
    for (const kind of ["morning", "evening", "checkin"] as const) {
      expect(line(kind, input.tasks)).toBe("「発表資料」は締切まであと1日、残り1時間40分ぶんやで。今日9時30分から25分、始めてええ？");
      expect(line(kind, [])).toBe("締切のあるタスクはまだないで。今日中に済ませる用事で、カレンダーにないもんはある？");
    }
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
    expect(blocked.call_goal).toContain("いまの作業は提案せず");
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
    expect(variables.opening_line).toBe("「原稿の推敲」は今日の案に入ってるで。次に作業できる時間を一緒に決めよか？");
  });

  it("いまの空きに集中が収まるときは時刻と作業名で誘う", async () => {
    const { variables } = await checkinFor({ ...input, level: "low", score: 30, tasks: [{ ...normal, load: "light" }] });
    expect(variables.opening_line).toBe("「資料の整理」は今日9時30分から25分の案やで。この時間に始めてええ？");
  });

  it.each([
    { clock: "09:55", kind: "wait", invitation: "今日の案に入ってるで。次に作業できる時間を一緒に決めよか？" },
    { clock: "09:40", kind: "wait", invitation: "今日の案に入ってるで。次に作業できる時間を一緒に決めよか？" },
    { clock: "09:35", kind: "start", invitation: "今日9時35分から25分の案やで。この時間に始めてええ？" },
  ])("同じ空きの中でもエンジンが開始を選ぶ5分前から時刻付きで誘う（$clock）", async ({ clock, kind, invitation }) => {
    const { plan, variables } = await checkinFor({ ...input, tasks: [{ ...work, planned_at: at(clock) }] });
    expect(plan.decision.next.kind).toBe(kind);
    expect(variables.opening_line).toBe(`「原稿の推敲」は${invitation}`);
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

  it("朝の通話だけ、作業の案の末尾に時刻と長さを1回だけ添え、健康の値や理由を渡さない", async () => {
    const plan = await buildDayPlan({ ...low, sleep: sleep(333) });
    const variables = (kind: CallKind) => buildCallVariables({
      kind, now: input.now, timeZone: input.timeZone, profile, plan, tasks: input.tasks,
      categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
    });
    const work = variables("evening").proposed_plan;
    expect(work).toMatch(/今日は\d+個の案/u);
    expect(work).not.toContain("25分");
    expect(work).not.toContain("休息");
    for (const kind of ["checkin", "manual", "nudge"] as const) expect(variables(kind).proposed_plan).toBe(work);
    expect(variables("morning").proposed_plan).toBe(`${work} / 休息の案: 12:30 から20分（1回だけ提案）`);
    expect(variables("morning").proposed_plan).not.toMatch(/333|117|睡眠|寝不足|体調|昨夜|心拍|点数/);
    expect(variables("morning").call_goal).toContain("合意");
  });
});
