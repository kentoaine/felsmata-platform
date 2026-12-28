import { expect, it } from "vitest";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { buildCallVariables, callMemorySources } from "../../src/calls/call-context";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { fakeNode } from "../tasks/fake-task-tree";
import { instant, studentDay } from "../planning/student-day";
import { taskRow } from "../tasks/task-tree-api";

function draft(due_at: string | null = instant("18:00")) {
  const task = taskRow({ title: "原稿", due_at, load: "light" });
  fakeNode(task, "下書き", { minutes: 20, minutes_source: "stated", splittable: false });
  return task;
}

async function context(changes: Partial<DayPlanInput> = {}) {
  const day = studentDay("09:00", "usual");
  const input = {
    ...day, tasks: [draft()], events: [], ...changes,
    profile: { ...day.profile, display_name: "架空アカウント", ai_consent_at: day.now, ai_consent_version: AI_CONSENT_VERSION },
  };
  const plan = await buildDayPlan(input);
  return {
    ...input, plan, deadlineRisks: plan.deadlineRisks, pausedTasks: plan.pausedTasks,
    kind: "manual" as const, categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  };
}

it("第一声は状況と問いを一つずつ伝え、表示名や既知の作業時刻を尋ねない", async () => {
  const input = await context();
  const call = buildCallVariables(input);
  expect(call.opening_line).toMatch(/^[^？?]*1件[^？?]*？$/u);
  expect(call.opening_line).not.toMatch(/やで|せや|やねん|やろ|聞いとるよ|何時/u);
  expect(call.user_name).toBe("");
  expect(JSON.stringify(call)).not.toContain(input.profile.display_name);
  expect(call.next_action).toContain("09:00から「下書き」（20分）");
  expect(input.profile.display_name).toBe("架空アカウント");
});

it("同意後も会議名と場所名を通話や記憶検索に渡さず、空き時間の根拠だけ残す", async () => {
  const event = { title: "架空の運営会議", place: { kind: "work" as const, name: "架空の会議室" },
    start: instant("10:00"), end: instant("11:00") };
  const input = await context({ events: [event] });
  const call = buildCallVariables(input);
  expect(call.schedule).toContain("10:00-11:00");
  expect(JSON.stringify(call)).not.toMatch(/架空の運営会議|架空の会議室/u);
  expect(callMemorySources(input).eventTitles).toEqual([]);
  expect(input.plan.events).toEqual([event]);
});

it("同じ予定名や表示名が他の欄にあっても伏せ、関係ない情報を残す", async () => {
  const event = { title: "架空の運営会議", start: instant("10:00"), end: instant("11:00") };
  const task = draft();
  task.goal = "架空の運営会議で共有できる";
  const input = await context({ tasks: [task], events: [event] });
  const call = buildCallVariables({ ...input,
    categories: ["学校", input.profile.display_name],
    recentSummaries: ["架空の運営会議で確認する", "資料は下書きから"],
    localMemories: ["呼び名は" + input.profile.display_name, "朝は静かな場所がいい"],
  });
  expect(JSON.stringify(call)).not.toMatch(/架空の運営会議|架空アカウント/u);
  expect(call.categories).toBe("学校");
  expect(call.open_tasks).toContain("下書き");
  expect(call.memory).toContain("資料は下書きから");
  expect(call.memory).toContain("朝は静かな場所がいい");
});

it("本人の入力に混ざった計測値や連絡先を、別の変数から読み上げない", async () => {
  const task = taskRow({ title: "心拍 123 bpm", goal: "架空@example.invalid" });
  fakeNode(task, "血圧 118/73 mmHg");
  const input = await context({ tasks: [task] });
  const call = buildCallVariables({ ...input, categories: ["作業", "HRV 48ms"], localMemories: ["脈拍 107 bpm"] });
  expect(JSON.stringify(call)).not.toMatch(/123|118\/73|架空@|48ms|107 bpm/u);
  expect(call.categories).toBe("作業");
});

it("休止中も実際の不足は今の計画の見込みとして残し、再開を促さない", async () => {
  const task = draft(instant("09:10"));
  const input = await context({ tasks: [task], declined: task.fm_task_nodes.map(node => ({
    actionId: node.id, until: "2026-12-08T04:00:00+09:00",
  })) });
  const [outlook] = input.plan.decision.outlooks;
  expect(outlook?.outlook).toBe("short");
  const call = buildCallVariables(input);
  expect(call.deadline_risk).toContain("原稿");
  expect(call.deadline_risk).toContain("09:10");
  expect(call.deadline_risk).toContain(String(outlook?.shortageMinutes) + "分不足");
  expect(call.deadline_risk).toContain("見込み");
  expect(call.next_action).toBe("なし");
  expect(call.open_tasks).toContain("今日はここまで");
  expect(call.opening_line).not.toMatch(/下書き|何時|再開/u);
});

it("休憩が次の一歩なら、作業の一覧も再開を促す指示にしない", async () => {
  const input = await context({ tiredAt: instant("09:00") });
  expect(input.plan.decision.next.kind).toBe("rest");
  const call = buildCallVariables(input);
  expect(call.next_action).toContain("休憩");
  expect(call.proposed_plan).toBe("なし");
  expect(call.open_tasks).toContain("下書き");
  expect(call.open_tasks).not.toContain("次は");
});

it("余白が少ないだけなら不足扱いせず、見通せない締切には安心を断言しない", async () => {
  const tight = await context({ tasks: [draft(instant("09:26"))] });
  expect(tight.plan.decision.outlooks[0]).toMatchObject({ outlook: "tight", shortageMinutes: 0 });
  expect(buildCallVariables(tight).deadline_risk).not.toMatch(/不足|残る見込み|見送り|迫っているものはない/u);
  const unknown = await context({ tasks: [draft("2027-01-07T09:00:00+09:00")] });
  expect(unknown.plan.decision.outlooks[0]?.outlook).toBe("unknown");
  expect(buildCallVariables(unknown).deadline_risk).toMatch(/未確認|不明|未取得/u);
});

it("締切を過ぎたときは、今から足りない分数に置き換えない", async () => {
  const input = await context({ tasks: [draft(instant("08:30"))] });
  const call = buildCallVariables(input);
  expect(call.deadline_risk).toMatch(/原稿.*08:30.*過ぎ/u);
  expect(call.deadline_risk).not.toContain("分不足");
});

it("記録のある締切はいつかと聞き直さず、変更は承認待ちとして扱う", async () => {
  const task = draft();
  task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "締切はいつ？", options: ["今日9時10分", "明日17時"] });
  const input = await context({ tasks: [task], questions: { pending: [], answered: new Map() } });
  expect(input.plan.decision.question).toMatchObject({ contact: true, topic: "task" });
  const call = buildCallVariables(input);
  expect(call.opening_line).not.toMatch(/いつ|何時|決まった|変更した/u);
  expect(call.opening_line).toContain("18時");
  expect(call.opening_line).toBe(call.question_text);
  expect(call.call_goal).toContain("承認");
});

it("以前に作られた締切の問いも、締切なしと確認した後は聞かない", async () => {
  const task = draft(null);
  task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "締切はいつ？", options: ["今日9時10分", "明日17時"] });
  const input = await context({ tasks: [task], questions: { pending: [], answered: new Map() } });
  expect(buildCallVariables(input).question_text).toContain("締切の日");
  const call = buildCallVariables({ ...input, subjects: [{ ...task, no_deadline_confirmed: true }] });
  expect(call.question_text).toBe("なし");
  expect(call.opening_line).not.toMatch(/締切|期限/u);
  expect(JSON.parse(call.question_options)).toEqual([]);
});

it("日付だけの締切には便宜上の23時59分を読み上げず、期限を過ぎた問いは使わない", async () => {
  const task = draft(instant("23:59"));
  task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "締切はいつ？", options: ["今日9時10分", "明日17時"] });
  const input = await context({ tasks: [task], questions: { pending: [], answered: new Map() } });
  const call = buildCallVariables(input);
  expect(call.opening_line).toContain("12月7日");
  expect(call.opening_line + call.open_tasks + call.deadline_risk).not.toMatch(/23時59分|23:59/u);
  const expired = buildCallVariables({ ...input, now: instant("09:10") });
  expect(expired.opening_line).toMatch(/1件.*足すもんある？$/u);
  expect(expired.question_text).toBe("なし");
  expect(JSON.parse(expired.question_options)).toEqual([]);
});

it("締切の相談は、選ばれた計画の不足だけを見込みとして一度伝える", async () => {
  const task = draft(instant("09:10"));
  const input = await context({ tasks: [task], questions: {
    pending: [], answered: new Map(), previous: new Map([[task.id, { outlook: "tight" }]]),
  } });
  expect(input.plan.decision.question).toMatchObject({ topic: "shortage", contact: true });
  const call = buildCallVariables(input);
  expect(call.opening_line).toContain(String(input.plan.decision.outlooks[0]?.shortageMinutes) + "分");
  expect(call.opening_line).toMatch(/見込み.*どうしよか？$/u);
  expect(call.question_text).toBe(call.opening_line);
  expect(call.next_action).toBe("なし");
});

it("夕方は仮の作業を確定扱いせず、読み上げる時間帯を維持する", async () => {
  const input = await context({ now: instant("16:59"), tasks: [draft(instant("21:00"))],
    questions: { pending: [], answered: new Map() } });
  expect(input.plan.decision.question).toMatchObject({ topic: "evening", contact: true });
  const call = buildCallVariables(input);
  expect(call.opening_line).toMatch(/^17時から18時.*予定.*？$/u);
  expect(call.opening_line).not.toMatch(/入れた|何時|下書き/u);
});
