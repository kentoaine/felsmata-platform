import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { app } from "../../../src/index";
import { callOffer } from "../../../src/calls/call-offers";
import { env, request } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";
import { instant } from "../../planning/student-day";
import { consented, taskRow } from "../../tasks/task-tree-api";
import { brainEnv } from "../brain/call-brain-worker";
import { fakeScheduler } from "../scheduling/fake-scheduler";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const started = z.object({ callId: z.uuid(), variables: z.record(z.string(), z.string()) });
const returned = z.object({
  offers: callOffer.omit({ taskId: true, actionId: true }).extend({ task: z.string() }).strict().array().max(3),
});
const task = { task: "t1" };
const busy = [{ start: instant("13:00"), end: instant("17:00") }];
const afternoon = { ...task, busy, day: "today", period: "afternoon", after: instant("13:00") };
const localFact = "版下の進行を担当する";

async function setup() {
  const db = server();
  const { objects, bindings: runtime } = await brainEnv();
  Object.assign(db.profile, consented);
  Object.assign(db.task, {
    project: "学生新聞", goal: "春号を発行する", fm_task_preparations: [{ node_id: db.node.id, summary: "取材メモから要点を整理" }],
  });
  db.node.done_criteria = "見出しと冒頭がそろう";
  const bindings = {
    ...env, ...runtime, ...fakeScheduler().bindings, OPENAI_API_KEY: "", OPENAI_MODEL: "",
    ELEVENLABS_CALL_BRAIN_AGENT_ID: "", ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID: "",
  };
  async function start(input: object = {}) {
    const result = await request("POST", "/v1/calls", {
      ...day, kind: "manual", supportsCallBrain: true, supportsTaskDecisions: true,
      future: { through: "2026-12-09", calendarChecked: true, busy: [] },
      personalFacts: [{ topic: "role", text: localFact }], ...input,
    }, { bindings });
    expect(result.status).toBe(201);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    const data: unknown = await result.json();
    expect(data).not.toHaveProperty("callBrainToken");
    const { callId, variables } = started.parse(data);
    const auth = variables.secret__call_token;
    assert(auth && /^Bearer [0-9a-f]{64}$/u.test(auth));
    const token = auth.slice(7);
    const state = objects.get(token);
    assert(state);
    expect(variables.secret__call_id).toBe(callId);
    const headers = { "Content-Type": "application/json", Authorization: auth, "X-Call-Id": callId };
    function post(name: string, args: object | string = task, override: Record<string, string> = {}) {
      return app.request("/v1/call-tools/" + name, {
        method: "POST", headers: { ...headers, ...override }, body: typeof args === "string" ? args : JSON.stringify(args),
      }, bindings);
    }
    return { post, callId, variables, token, state, headers };
  }
  return { ...db, start, bindings };
}

it("ai-v2 では題名なしで道具を使え、ai-v3 の同意を戻したら題名を持つ通話の道具を止める", async () => {
  const { start, profile } = await setup();
  const input = { events: busy, eventTitles: [{ start: instant("13:00"), title: "原稿の相談会" }] };
  Object.assign(profile, { ai_consent_version: "ai-v2" });
  const previous = await start(input);
  expect(previous.variables.call_brief).not.toContain(localFact);
  expect(previous.variables.call_brief).not.toContain("原稿の相談会");
  const result = await previous.post("find_times", { ...afternoon, busy: [] });
  expect(result.status).toBe(200);
  expect(await result.text()).not.toContain("原稿の相談会");
  Object.assign(profile, { ai_consent_version: "ai-v3" });
  const current = await start(input);
  expect(current.variables.call_brief).toContain("原稿の相談会");
  Object.assign(profile, { ai_consent_version: "ai-v2" });
  expect((await current.post("find_times", { ...afternoon, busy: [] })).status).toBe(401);
});

it("印の無い通話、別の通話、有効期限切れと通話終了後を拒む。道具の印を Custom LLM に流用できない", async () => {
  const { start, calls } = await setup();
  const a = await start(), b = await start();
  const invalid: Record<string, string>[] = [
    { Authorization: "" }, { Authorization: a.token }, { Authorization: b.headers.Authorization },
    { Authorization: "Bearer " + "f".repeat(64) }, { "X-Call-Id": "" }, { "X-Call-Id": b.callId },
  ];
  for (const headers of invalid) {
    const rejected = await a.post("task_detail", task, headers);
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({ error: "invalid_call" });
  }
  expect(await a.state.brain.begin([])).toBeUndefined();
  expect((await a.post("task_detail")).status).toBe(200);
  const stored = calls[0];
  assert(stored);
  stored.ended_at = day.now;
  expect((await a.post("task_detail")).status).toBe(401);
  const expires = b.state.alarm();
  assert(expires);
  vi.useFakeTimers({ toFake: ["Date"], now: expires });
  expect((await b.post("task_detail")).status).toBe(401);
  expect(b.state.data.size).toBe(0);
  expect(b.state.alarm()).toBeUndefined();
});

it.each([true, false])("本人が始めた相談では対象の指定が %s でも道具を15分使える", async targeted => {
  const { start, task: work, node } = await setup();
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now });
  const target = targeted ? { actionId: node.id, taskId: work.id } : {};
  const { post, state, variables } = await start({ kind: "nudge", shortCallKind: "action", ...target });
  vi.setSystemTime(now + 180_000);
  expect((await post("task_detail")).status).toBe(200);
  expect(variables.call_brief).toContain("本人が始めた相談");
  state.brain = state.restart();
  vi.setSystemTime(now + 899_999);
  const { offers } = returned.parse(await (await post("find_times")).json());
  expect(offers.length).toBeGreaterThan(0);
  vi.setSystemTime(now + 900_000);
  expect((await post("task_detail")).status).toBe(401);
  expect(state.data.size).toBe(0);
});

it("行動だけを指定したサーバー着信の道具は3分で切れる", async () => {
  const { start, node } = await setup();
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now });
  const { post, state, variables } = await start({ kind: "nudge", shortCallKind: "action", actionId: node.id });
  expect(variables.call_brief).not.toContain("本人が始めた相談");
  vi.setSystemTime(now + 179_999);
  expect((await post("task_detail")).status).toBe(200);
  vi.setSystemTime(now + 180_000);
  expect((await post("task_detail")).status).toBe(401);
  expect(state.data.size).toBe(0);
});

it("資料と印と本人の補足は保管領域で読めず、再起動後にも本人の RLS で照合する。許可撤回後は返さない", async () => {
  const { start, calls, db, profile, node } = await setup();
  const { variables, token, state, post } = await start();
  expect(variables.call_brief).toContain(localFact);
  const stored = JSON.stringify([...state.data.entries()]);
  for (const value of [token, "取材メモ", "学生新聞", localFact, "accessToken", node.id]) {
    expect(stored.includes(value)).toBe(false);
  }
  for (const value of [token, localFact]) expect(JSON.stringify(calls).includes(value)).toBe(false);
  state.brain = state.restart();
  const response = await post("task_detail");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const result: unknown = await response.json();
  expect(result).toMatchObject({
    task: "t1", title: "原稿", project: "学生新聞", goal: "春号を発行する", dueAt: instant("21:00"),
    actions: [{ title: "下書き", doneWhen: "見出しと冒頭がそろう", preparation: "取材メモから要点を整理" }],
  });
  for (const value of [localFact, node.id, token]) expect(JSON.stringify(result).includes(value)).toBe(false);
  const auth = db.mock.calls.filter(([url]) => url.origin === env.SUPABASE_URL)
    .map(([, init]) => new Headers(init.headers).get("Authorization"));
  expect(auth.every(header => !!header && header === auth[0])).toBe(true);
  profile.ai_consent_at = null;
  expect((await post("task_detail")).status).toBe(401);
  expect((await post("find_times", afternoon)).status).toBe(401);
});

it("追加の予定を通話内で共有し、違う通話に持ち越さない。再送・再起動後にも同じ案を一度だけ追記する", async () => {
  const { start, calls, db, node } = await setup();
  const { post, state } = await start();
  const read = async (args: object) => returned.parse(await (await post("find_times", args)).json()).offers;
  const before = callOffer.array().parse(calls[0]?.offers);
  const offers = await read(afternoon);
  expect(offers.length).toBeGreaterThan(0);
  expect(offers.every(o => o.task === "t1" && o.source === "tool" && Date.parse(o.startAt) >= Date.parse(instant("17:00")))).toBe(true);
  expect(offers[0]?.spoken).toContain("13時からの予定のあと");
  state.brain = state.restart();
  const initial = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: initial + 120_000 });
  expect(await read(afternoon)).toEqual(offers);
  expect(await read({ ...afternoon, busy: [] })).toEqual(offers);
  const saved = callOffer.array().parse(calls[0]?.offers);
  expect(saved).toHaveLength(before.length + offers.length);
  expect(saved.slice(before.length)).toEqual(offers.map(({ task: ref, ...o }) => {
    expect(ref).toBe("t1");
    return { ...o, spoken: o.spoken.replace("13時からの予定のあと、", ""), taskId: before[0]?.taskId, actionId: node.id };
  }));
  const patches = db.mock.calls.filter(([url, init]) => url.pathname.endsWith("/fm_calls") && init.method === "PATCH");
  expect(patches).toHaveLength(1);
  vi.useRealTimers();
  const other = await start();
  const available = returned.parse(await (await other.post("find_times", { ...afternoon, busy: [] })).json()).offers;
  expect(available.some(o => Date.parse(o.startAt) < Date.parse(instant("17:00")))).toBe(true);
});

it.each([
  { kind: "manual" },
  { kind: "manual", places: [{ start: instant("08:30"), end: instant("11:30"), kind: "home" }] },
  { kind: "manual", events: [{ start: instant("11:00"), end: instant("14:00") }] },
  { kind: "checkin", shortCallKind: "before_event", events: [{ start: instant("11:00"), end: instant("12:00") }] },
])("用件書の冒頭で出した一案への「うん」が通話後の開始候補に残る %#", async input => {
  const { start, calls, bindings, task: work } = await setup();
  const { callId, variables } = await start(input);
  const offer = callOffer.array().parse(calls[0]?.offers)[0];
  assert(offer && variables.opening_line);
  const finish = await request("POST", "/v1/calls/" + callId + "/finish", {
    transcript: "キャラクター: " + variables.opening_line + "\n本人: うん",
  }, { bindings });
  expect(finish.status).toBe(200);
  expect(await finish.json()).toMatchObject({ items: [
    { item_group: "plan", detail: { taskId: work.id, startAt: offer.startAt } },
  ] });
});

it.each([
  ["冒頭", "図案の相談"], ["道具", "図案の相談"], ["冒頭", "11時集合"], ["道具", "11時集合"],
])("%sの案に予定名「%s」を添えても、保存せずに「うん」と答えた開始を残す", async (source, title) => {
  const { start, calls, bindings, task: work, db } = await setup();
  const event = { start: instant("11:00"), end: instant("14:00") };
  const earlier = { start: instant("08:30"), end: instant("09:30") };
  const { post, callId, variables } = await start({ events: [earlier, event], eventTitles: [{ start: event.start, title }] });
  const { offers } = returned.parse(await (await post("find_times", { ...task, after: event.end })).json());
  const next = offers[0];
  const saved = callOffer.array().parse(calls[0]?.offers);
  assert(next && saved[0] && variables.opening_line);
  expect(variables.opening_line).toContain(title + "の合間に");
  expect(next.spoken).toContain(title + "のあと");
  expect(saved.some(o => o.id === next.id)).toBe(true);
  expect(JSON.stringify(saved)).not.toContain(title);
  const prompt = source === "冒頭" ? variables.opening_line : "下書き、" + next.spoken + "でどう？";
  const finish = await request("POST", "/v1/calls/" + callId + "/finish", {
    transcript: "キャラクター: " + prompt + "\n本人: うん",
  }, { bindings });
  expect(finish.status).toBe(200);
  const result = z.object({ items: z.object({ detail: z.record(z.string(), z.unknown()) }).array() }).parse(await finish.json());
  expect(result.items).toMatchObject([{ detail: { taskId: work.id, startAt: source === "冒頭" ? saved[0].startAt : next.startAt } }]);
  expect(result.items[0]?.detail.needsConfirmation).not.toBe(true);
  const writes = db.mock.calls.filter(([url]) => url.origin === env.SUPABASE_URL).map(([, init]) => init.body);
  expect(JSON.stringify(writes)).not.toContain(title);
});

it("案を出さずに終えた通話も予定名を要約に残さない", async () => {
  const { start, calls, bindings, db } = await setup();
  const event = { start: instant("11:00"), end: instant("12:00") };
  const title = "図案の相談";
  const { callId, variables } = await start({ kind: "intake", events: [event], eventTitles: [{ start: event.start, title }] });
  expect(variables.call_brief).toContain(title);
  expect(calls[0]?.offers).toEqual([]);
  const handle = db.getMockImplementation();
  assert(handle);
  db.mockImplementation((url, init) => url.hostname === "api.openai.com"
    ? Response.json({ choices: [{ message: { content: JSON.stringify({ summary: title + "を予定", items: [] }) } }] })
    : handle(url, init));
  const finish = await request("POST", "/v1/calls/" + callId + "/finish", {
    transcript: "キャラクター: " + title + "があるね。\n本人: 明日は資料を読むよ。",
  }, { bindings: { ...bindings, OPENAI_API_KEY: "test", OPENAI_MODEL: "test" } });
  expect(finish.status).toBe(200);
  expect(await finish.json()).toMatchObject({ call: { summary: "" } });
  expect(JSON.stringify(calls)).not.toContain(title);
});

it("通話中の案と返事が確認画面に残り、提示しなかった枠は残らない", async () => {
  const { start, bindings, task: work } = await setup();
  const { post, callId } = await start();
  const { offers } = returned.parse(await (await post("find_times", afternoon)).json());
  const first = offers[0];
  assert(first);
  const finish = await request("POST", "/v1/calls/" + callId + "/finish", {
    transcript: "キャラクター: 下書き、" + first.spoken + "でどう？\n本人: うん",
  }, { bindings });
  expect(finish.status).toBe(200);
  expect(await finish.json()).toMatchObject({ items: [
    { item_group: "plan", detail: { taskId: work.id, startAt: first.startAt } },
  ] });
});

it("初回の対話で聞いた候補と作業の進み具合だけを、用件書と道具で伝える", async () => {
  const { start, task: work, tasks, db, profile } = await setup();
  const origin = { kind: "chat" as const, label: "初回の対話", excerpt: "下書きまで完了" };
  Object.assign(work, { source: "mcp", origin });
  tasks.push(
    taskRow({ status: "inbox", source: "mcp", title: "冊子の印刷", origin: { ...origin, excerpt: "校正待ち" } }),
    taskRow({ source: "mcp", title: "会場の確認", origin: { ...origin, label: "別の対話", excerpt: "会議の議事録" } }),
    taskRow({ status: "inbox", source: "mcp", title: "掲示物", origin: { ...origin, excerpt: "睡眠時間を記録した" } }),
    taskRow({ status: "inbox", source: "mcp", title: "発送", origin: { ...origin, excerpt: "見積もり待ち" } }),
  );
  const { post, variables } = await start({ kind: "intake" });
  expect(variables.call_brief).toContain("下書きまで完了");
  expect(variables.call_brief).toContain("校正待ち");
  expect(JSON.stringify(variables)).not.toMatch(/会議の議事録|睡眠時間|見積もり待ち/u);
  expect(await (await post("task_detail")).json()).toMatchObject({ title: "原稿", progressNote: "下書きまで完了" });
  expect(await (await post("task_detail", { task: "t2" })).json()).toMatchObject({ title: "冊子の印刷", progressNote: "校正待ち" });
  expect(await (await post("task_detail", { task: "t3" })).json()).not.toHaveProperty("progressNote");
  expect(db.mock.calls.some(([url]) => url.searchParams.get("select")?.includes("origin:fm_task_origins(kind,label,excerpt)"))).toBe(true);
  Object.assign(profile, { ai_consent_at: null });
  expect((await start({ kind: "intake" })).variables.call_brief).not.toMatch(/下書きまで完了|校正待ち/u);
});

it("締切なしと確認済みの作業と候補を聞き直さず、未確認のものと道具でも区別する", async () => {
  const { start, task: work, tasks, db } = await setup();
  Object.assign(work, { due_at: null, no_deadline_confirmed: true });
  tasks.push(Object.assign(taskRow({ status: "inbox", title: "案内の印刷", due_at: null }), { no_deadline_confirmed: true }),
    taskRow({ status: "inbox", title: "会場の確認", due_at: null }));
  const { post, variables } = await start({ kind: "intake" });
  const brief = z.object({ background: z.string().array(), unknowns: z.string().array() }).parse(JSON.parse(z.string().parse(variables.call_brief)));
  expect(brief.background.filter(text => text.includes("締切なし"))).toHaveLength(2);
  expect(brief.unknowns.filter(text => /締切の有無|締切が合/u.test(text))).toEqual(["「会場の確認」の締切の有無と期限"]);
  expect(await (await post("task_detail")).json()).toMatchObject({ title: "原稿", noDeadlineConfirmed: true });
  expect(await (await post("task_detail", { task: "t2" })).json()).toMatchObject({ title: "案内の印刷", noDeadlineConfirmed: true });
  expect(await (await post("task_detail", { task: "t3" })).json()).not.toHaveProperty("noDeadlineConfirmed");
  expect(db.mock.calls.some(([url]) => url.searchParams.get("select")?.includes("no_deadline_confirmed"))).toBe(true);
});

it("候補確認の冒頭に対する「うん」はその一件だけを採用の確認に回す", async () => {
  const { start, tasks, bindings } = await setup();
  const candidate = taskRow({ status: "inbox", project: "企画展", title: "案内の掲示", due_at: instant("18:00") });
  tasks.push(candidate, taskRow({ status: "inbox", project: "読書会", title: "会場の予約" }));
  const { callId, variables } = await start({ kind: "intake" });
  assert(variables.opening_line);
  expect(variables.opening_line).toMatch(/候補が2件.*企画展.*案内の掲示.*自分の用件/u);
  expect(variables.proposed_plan).toBe("なし");
  const finish = await request("POST", "/v1/calls/" + callId + "/finish?supportsTaskDecisions=true", {
    transcript: "キャラクター: " + variables.opening_line + "\n本人: うん",
  }, { bindings });
  expect(finish.status).toBe(200);
  expect(await finish.json()).toMatchObject({ items: [
    { item_group: "plan", title: "案内の掲示", detail: { taskId: candidate.id, intake: "adopt" } },
  ] });
});

it("小さい一歩が元から短くても、読み上げた分数で開始案を記録する", async () => {
  const { start, node, calls } = await setup();
  node.minutes = 10;
  const { post } = await start();
  const response = await post("find_times", { ...task, smallStep: true });
  expect(response.status).toBe(200);
  const { offers } = returned.parse(await response.json());
  expect(offers[0]).toMatchObject({ minutes: 10, spoken: "今から10分", source: "tool" });
  const saved = callOffer.array().parse(calls[0]?.offers);
  expect(saved.find(offer => offer.id === offers[0]?.id)).toMatchObject({ actionId: node.id, minutes: 10, source: "tool" });
});

it("遅らせたときの見通しを検査し、試算そのものは開始の案にしない", async () => {
  const { start, calls } = await setup();
  const { post } = await start();
  const before = structuredClone(calls);
  const late = await post("check_change", { ...task, change: "stop_today" });
  expect(await late.json()).toMatchObject({ fits: false, outlook: "short" });
  const moved = await post("check_change", { ...task, change: "postpone", until: instant("12:00") });
  expect(await moved.json()).toMatchObject({ fits: true, remainingMinutes: 20 });
  expect(calls).toEqual(before);
});

it("採否に対応しない端末では、候補を用件書にも通話中の道具にも渡さない", async () => {
  const { start, tasks } = await setup();
  tasks.push(taskRow({ title: "掲示物", status: "inbox" }));
  const legacy = await start({ supportsTaskDecisions: false });
  expect(legacy.variables.call_brief).not.toContain("掲示物");
  expect((await legacy.post("task_detail", { task: "t2" })).status).toBe(400);
  const current = await start();
  expect(current.variables.call_brief).toContain("掲示物");
  expect((await current.post("task_detail", { task: "t2" })).status).toBe(200);
});

it("短い通話は対象に限り、未入力の ID や題名を勝手に読み出させない", async () => {
  const { start, tasks, node } = await setup();
  tasks.push(taskRow({ title: "別の候補", status: "inbox" }));
  const { post, variables } = await start({ kind: "nudge", actionId: node.id });
  expect(variables.call_brief).toContain(localFact);
  expect((await post("task_detail")).status).toBe(200);
  expect((await post("task_detail", { task: "t2" })).status).toBe(400);
  for (const invalid of [{ ...task, name: "find_times" }, { task: node.id }, { ...task, title: "用事" }, "{", "[]"]) {
    const response = await post("task_detail", invalid);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_input" });
  }
  expect((await post("other")).status).toBe(400);
  const invalidBusy = await post("find_times", { task: "t2", busy: [{ start: instant("09:00"), end: instant("23:00") }] });
  expect(invalidBusy.status).toBe(400);
  const available = returned.parse(await (await post("find_times")).json());
  expect(available.offers.length).toBeGreaterThan(0);
});

it("DB に案を書けないときは音声に時刻を渡さない", async () => {
  const { start, db } = await setup();
  const { post } = await start();
  const handle = db.getMockImplementation();
  assert(handle);
  db.mockImplementation((url, init) => url.pathname.endsWith("/fm_calls") && init.method === "PATCH"
    ? new Response(null, { status: 503 }) : handle(url, init));
  const result = await post("find_times", afternoon);
  expect(await result.json()).toEqual({ status: "unavailable", spoken: "いまは確かめられん" });
});

it("応答を待つ時間は通話中の道具全体で2.5秒以内。途中で止まっても説明できる", async () => {
  const { start } = await setup();
  const { post, state } = await start();
  const elapsed = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(elapsed.signal);
  vi.spyOn(state.brain, "toolState").mockImplementation(() => {
    elapsed.abort();
    return new Promise(() => undefined);
  });
  const response = await post("find_times", afternoon);
  expect(timeout).toHaveBeenCalledOnce();
  expect(timeout.mock.calls[0]?.[0]).toBeLessThan(2500);
  expect(await response.json()).toEqual({ status: "unavailable", spoken: "いまは確かめられん" });
});
