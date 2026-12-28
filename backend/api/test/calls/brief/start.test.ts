import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { callOffer } from "../../../src/calls/call-offers";
import { request } from "../../groups/group-request";
import { context, day, server } from "../../planning/question-api";
import { instant } from "../../planning/student-day";
import { consented, taskRow } from "../../tasks/task-tree-api";
import { fakeScheduler } from "../scheduling/fake-scheduler";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const result = z.object({
  callId: z.uuid(), variables: z.record(z.string(), z.string()), decision: z.object({ question: z.unknown().optional() }),
});
const content = z.object({
  opening: z.string(), purpose: z.string(), background: z.string().array(), unknowns: z.string().array(),
  offers: z.object({ task: z.string(), id: z.string(), spoken: z.string() }).array(),
});

function start(input: object) {
  return request("POST", "/v1/calls", { ...day, kind: "manual", supportsCallBrain: true, ...input }, fakeScheduler());
}

async function read(input: object) {
  const response = await start(input);
  expect(response.status).toBe(201);
  const call = result.parse(await response.json());
  const brief = content.parse(JSON.parse(z.string().parse(call.variables.call_brief)));
  expect(call.variables.opening_line).toBe(brief.opening);
  return { ...call, brief };
}

const fact = { topic: "role", text: "広報班で展示の案内を担当" };
const event = { start: instant("11:00"), end: instant("12:00"), title: "共有前の題名" };
const title = { start: event.start, title: "原稿の相談会" };
const material = {
  personalFacts: [fact, { topic: "tool", text: "睡眠時間を測っている" }],
  events: [event], eventTitles: [title],
  places: [{ kind: "home", name: "南棟", start: instant("08:30"), end: instant("11:00") }],
};

it.each([undefined, false, "true"])("採否に対応しない端末の intake は通話を作る前に断る（%s）", async supportsTaskDecisions => {
  const { db } = server();
  const response = await start({ kind: "intake", supportsTaskDecisions });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_input" });
  expect(db).not.toHaveBeenCalled();
});

it.each(["morning", "evening", "manual"])("旧端末の %s は候補や作業の終わりの確認なしで始められる", async kind => {
  const { tasks } = server();
  tasks.push(taskRow({ status: "inbox", title: "配布用の地図" }), taskRow({ title: "掲示物" }));
  for (const flags of [{ supportsCallBrain: false }, {}, { supportsTaskDecisions: false }]) {
    const { variables, brief } = await read({ kind, ...flags });
    expect(variables.call_kind).toBe(kind);
    expect(variables.call_brief).not.toMatch(/配布用の地図|候補|終わりの形|一区切り/u);
    expect(brief.background.join(" ")).toContain("下書き");
  }
});

it("作業も確認できる候補もない朝は、予定の抜けを聞かずに新しい用件だけを受け付ける", async () => {
  const { tasks } = server();
  tasks.length = 0;
  const empty = await read({ kind: "morning", supportsTaskDecisions: true });
  expect(empty.brief.opening).toMatch(/0件.*足すもんある？/u);
  expect(empty.brief.unknowns).toEqual(["足すもんある？"]);
  expect(empty.variables.call_brief).not.toMatch(/カレンダー|足りない条件/u);
  tasks.push(taskRow({ title: "掲示物", status: "inbox" }));
  const legacy = await read({ kind: "morning" });
  expect(legacy.brief.opening).toBe(empty.brief.opening);
  const current = await read({ kind: "morning", supportsTaskDecisions: true });
  expect(current.brief.opening).toContain("候補が1件");
});

it("終わりの形を確認できる端末にだけ、あいまいな作業を切り出す", async () => {
  const { task } = server();
  task.fm_task_nodes = [];
  const legacy = await read({});
  expect(legacy.variables.call_brief).not.toMatch(/終わりの形|一区切り|この一歩/u);
  const current = await read({ supportsTaskDecisions: true });
  expect(current.brief.opening).toContain("何ができたら一区切りにする？");
});

it.each([
  { due_at: instant("21:00"), no_deadline_confirmed: false, ask: false },
  { due_at: null, no_deadline_confirmed: true, ask: false },
  { due_at: null, no_deadline_confirmed: false, ask: true },
])("あいまいな作業でも締切を聞くのは未確認のときだけ %#", async ({ due_at, no_deadline_confirmed, ask }) => {
  const { task } = server();
  Object.assign(task, { due_at, no_deadline_confirmed, fm_task_nodes: [] });
  const { brief, variables } = await read({ supportsTaskDecisions: true });
  expect(brief.opening).toContain("何ができたら一区切りにする？");
  expect(brief.unknowns.some(item => item.includes("締切"))).toBe(ask);
  expect(variables.call_brief).toContain("find_times");
  expect(variables.call_brief?.includes("締切があるかを確かめ")).toBe(ask);
});

it.each(["2026-12-06T10:00:00+09:00", instant("03:59")])("前の計画日の開始 %s は遅れにせず、今日の一案を出す", async plannedAt => {
  const { db, task } = server();
  task.planned_at = plannedAt;
  const { brief } = await read({});
  expect(brief.opening).toBe("「下書き」、今から20分でどう？");
  expect(db.mock.calls.some(([url]) => url.pathname.endsWith("/fm_focus_sessions"))).toBe(false);
});

it("計画日の境目からの合意は今日の着手記録を確かめてから扱う", async () => {
  const { db, task, node } = server();
  task.planned_at = instant("04:00");
  const pending = await read({});
  expect(pending.brief.opening).toBe("「下書き」、手つけられそう？");
  const handle = db.getMockImplementation();
  assert(handle);
  db.mockImplementation((url, init) => url.pathname.endsWith("/fm_focus_sessions")
    ? Response.json([{ node_id: node.id, step_id: null }]) : handle(url, init));
  expect((await read({})).brief.opening).not.toContain("手つけられそう");
});

it("候補と背景、予定は用件書で使い、端末の補足と予定名を保存・記録・検索しない", async () => {
  const { db, calls, profile, task, tasks, node } = server();
  Object.assign(profile, consented);
  tasks.push(taskRow({ status: "inbox", title: "配布用の地図", project: "学園祭" }));
  task.project = "広報誌";
  task.goal = "春号を発行する";
  Object.assign(task, { fm_task_preparations: [{ node_id: node.id, summary: "取材先の一覧を整理済み" }] });
  const logs = (["info", "warn", "error", "log", "debug"] as const).map(key => vi.spyOn(console, key).mockImplementation(() => undefined));
  const { brief, variables } = await read({ kind: "intake", supportsTaskDecisions: true, ...material });
  expect(brief.purpose).toBe("intake");
  expect(brief.opening).toMatch(/1件のプロジェクト.*候補が1件.*学園祭.*配布用の地図/u);
  expect(brief.unknowns.join(" ")).toMatch(/配布用の地図.*締切/u);
  expect(brief.offers).toEqual([]);
  const background = brief.background.join(" ");
  for (const text of [fact.text, title.title, "寝る準備", "就寝", "自宅", "広報誌", "春号を発行", "取材先の一覧"]) {
    expect(background).toContain(text);
  }
  expect(JSON.stringify(variables)).not.toMatch(/南棟|睡眠時間|共有前の題名/u);
  expect(calls[0]).toMatchObject({ kind: "intake", offers: [] });
  expect(calls[0]).not.toHaveProperty("day_question");
  const outbound = db.mock.calls.map(([url, init]) => [url.search, init.body]);
  for (const text of [fact.text, title.title]) {
    expect(JSON.stringify([calls, outbound, logs.map(log => log.mock.calls)])).not.toContain(text);
  }
});

it.each([
  ["ai-v2", day.now, true], ["ai-v3", null, false], ["ai-v4", day.now, false],
] as const)("保存済みの版 %s と時刻 %s では通話用の追加資料を捨て、従来の許可は守る", async (version, at, existing) => {
  const { profile, task, node, calls } = server();
  Object.assign(profile, { ai_consent_version: version, ai_consent_at: at });
  Object.assign(task, { fm_task_preparations: [{ node_id: node.id, summary: "案内文を整理済み" }] });
  const { variables, brief } = await read({ ...material, aiConsent: { enabled: true, version: "ai-v3" } });
  expect(JSON.stringify(variables)).not.toMatch(/広報班|相談会|共有前の題名/u);
  expect(brief.background.join(" ")).toContain("11時からの予定");
  expect(brief.background.join(" ").includes("案内文を整理済み")).toBe(existing);
  expect(calls[0]).toMatchObject({ summary_from_approval: false });
});

it("ai-v2 の端末が追加資料を送っても従来の一問と同じ動きにする", async () => {
  const { profile } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  Object.assign(profile, { ai_consent_version: "ai-v2", ai_consent_at: day.now });
  const input = { kind: "morning", supportsCallBrain: false };
  const without = await read(input);
  const withExtras = await read({ ...input, personalFacts: [fact], eventTitles: [title] });
  expect(without.variables.question_text).not.toBe("なし");
  expect(withExtras.variables.question_text).toBe(without.variables.question_text);
});

it("本人が許可していない資料は渡さず、題名を受け取らない予定は時刻で示す", async () => {
  const { profile, task, node } = server();
  Object.assign(task, { fm_task_preparations: [{ node_id: node.id, summary: "配布手順の要約" }] });
  Object.assign(profile, { ai_consent_version: "ai-v1", ai_consent_at: day.now });
  const unconfirmed = await read(material);
  expect(JSON.stringify(unconfirmed.variables)).not.toMatch(/広報班|相談会|配布手順|南棟|共有前の題名/u);
  Object.assign(profile, consented);
  const omitted = await read({ ...material, eventTitles: [] });
  expect(omitted.brief.background.join(" ")).toContain("11時からの予定");
  expect(JSON.stringify(omitted.variables)).not.toMatch(/南棟|共有前の題名/u);
});

it("案は作業と開始と分数だけで、滞在中の場所は聞かれたときに答えられるよう背景に置く", async () => {
  const { profile, task } = server();
  Object.assign(profile, consented);
  const atHome = await read(material);
  expect(atHome.brief.opening).toBe("「下書き」、今から20分でどう？");
  expect(atHome.brief.background).toContain("いまいる場所は自宅");
  expect(atHome.variables.call_brief).not.toContain("南棟");
  task.due_at = "2026-12-08T18:00:00+09:00";
  const tomorrow = await read({ ...material, kind: "evening", future: { through: "2026-12-09", calendarChecked: true, busy: [] } });
  expect(tomorrow.variables.call_brief).not.toMatch(/明日[^。]+自宅で/u);
});

it("用件書の通話では画面の一問を保存せず、通話後に本人の申し出を確認項目に残す", async () => {
  const { calls, node } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  node.progress_percent = 0;
  const { callId, variables, decision } = await read({ kind: "morning" });
  expect(decision.question).toBeTruthy();
  expect(variables.question_text).toBe("なし");
  expect(calls[0]).not.toHaveProperty("day_question");
  const saved = await request("POST", "/v1/calls/" + callId + "/finish?supportsActionProgress=true",
    { transcript: "本人: 下書きは半分進んだ。" }, fakeScheduler());
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    items: [{ item_group: "plan", detail: { actionProgress: { actionId: node.id, percent: 50 } } }],
  });
});

it.each([true, false])("開始時に全案の作業と行動を通話に記録し、音声には参照名だけを渡す（supportsCallBrain=%s）", async supportsCallBrain => {
  const { calls, task, node } = server();
  const { brief, variables } = await read({ supportsCallBrain });
  const offers = callOffer.array().parse(calls[0]?.offers);
  expect(offers).toHaveLength(1);
  expect(offers[0]).toMatchObject({ taskId: task.id, actionId: node.id, title: "下書き", source: "brief" });
  expect(brief.offers).toEqual(offers.map(({ id, spoken }) => ({ task: "t1", id, spoken })));
  expect(variables.call_brief).not.toContain(task.id);
  expect(variables.call_brief).not.toContain(node.id);
  expect(offers[0]?.spoken).toBe("今から20分");
  expect(variables.proposed_plan).toBe("次は09:00 原稿「下書き」（20分）");
  expect(variables.next_action).toBe("09:00から「下書き」（20分）");
  expect(variables).toMatchObject({ question_options: "[]", user_name: "", call_kind: "manual" });
});

it("今夜に空きがあっても、画面の要約と従来の台本に明日以降の案だけを渡す", async () => {
  const { task } = server();
  task.due_at = "2026-12-08T18:00:00+09:00";
  const { brief, variables } = await read({ kind: "evening", now: instant("18:00"),
    future: { through: "2026-12-09", calendarChecked: true, busy: [] } });
  expect(brief.offers[0]?.spoken).toMatch(/^明日/u);
  expect(variables.verified_plan_summary).toMatch(/明日以降.*下書き/u);
  expect(variables.verified_plan_summary).not.toContain("今日の案");
  expect(variables.next_action).toContain(brief.offers[0]?.spoken);
  const unchecked = await read({ kind: "evening", now: instant("18:00") });
  expect(unchecked.brief.offers).toEqual([]);
  expect(unchecked.variables.verified_plan_summary).not.toContain("下書き");
  expect(unchecked.variables.proposed_plan).toBe("なし");
});

it("project 列をまだ読めない DB でも候補、締切とゴールを使える", async () => {
  const { db, tasks } = server();
  tasks.push(taskRow({ status: "inbox", title: "ポスター", goal: "掲示する", due_at: instant("17:00") }));
  const handle = db.getMockImplementation();
  assert(handle);
  const requests: string[] = [];
  db.mockImplementation((url, init) => {
    const fields = url.searchParams.get("select") ?? "";
    if (url.pathname.endsWith("/fm_tasks") && fields.includes("done_criteria")) {
      requests.push(fields);
      if (fields.includes("project")) return new Response(null, { status: 400 });
    }
    return handle(url, init);
  });
  const { brief } = await read({ kind: "intake", supportsTaskDecisions: true });
  expect(requests).toHaveLength(2);
  expect(brief.background.join(" ")).toMatch(/ポスター.*締切.*17時.*掲示する/u);
});

it.each([
  { personalFacts: Array.from({ length: 25 }, () => fact) },
  { personalFacts: [{ ...fact, text: "係".repeat(201) }] },
  { personalFacts: [{ ...fact, topic: "other" }] },
  { eventTitles: Array.from({ length: 41 }, () => title) },
  { eventTitles: [{ ...title, title: "会".repeat(41) }] },
  { eventTitles: [{ ...title, start: "2026-12-07T11:00:00" }] },
])("範囲外の補足を保存せず、エラーにも転記しない %#", async input => {
  const { db } = server();
  const response = await start(input);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_input" });
  expect(db).not.toHaveBeenCalled();
});

it("時刻が一致した許可済みの題名を読み上げ、照合用の案には日時と分数だけを残す", async () => {
  const { profile, calls } = server();
  Object.assign(profile, consented);
  const events = [{ start: instant("08:30"), end: instant("09:30"), title: "" }, { ...event, end: instant("13:00") }];
  const readCall = (start: string) => read({ events, eventTitles: [{ ...title, start }] });
  const matching = await readCall(new Date(event.start).toISOString());
  const spoken = "8時30分からの予定と原稿の相談会の合間に、9時40分から20分";
  expect(matching.brief.opening).toContain(spoken);
  expect(matching.brief.offers).toMatchObject([{ spoken }]);
  expect(JSON.stringify(calls[0])).not.toContain(title.title);
  expect(calls[0]?.offers).toMatchObject([{ spoken: "9時40分から20分" }]);
  const mismatch = await readCall(instant("11:05"));
  expect(mismatch.brief.opening).toContain("8時30分からの予定と11時からの予定の合間に、9時40分から20分");
  expect(JSON.stringify(calls[1]?.offers)).not.toContain(title.title);
  const free = await read({ events: events.slice(1), eventTitles: [title] });
  expect(free.brief.offers).toMatchObject([{ spoken: "今から20分" }]);
  expect(free.brief.opening).not.toContain(title.title);
});
