import { afterEach, expect, it, vi } from "vitest";
import { optionHash } from "../../src/planning/answer-record";
import type { CallVariables } from "../../src/calls/call-context";
import type { CallItemRow } from "../../src/models";
import { fakeScheduler } from "./scheduling/fake-scheduler";
import { fakeNode } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";
import { request } from "../groups/group-request";
import { answer, context, day, question, readPlan, server } from "../planning/question-api";
import { instant } from "../planning/student-day";

afterEach(() => { vi.unstubAllGlobals(); });

async function begin(input: object = day, support = "?supportsDayAnswers=true") {
  const { bindings, CALL_SCHEDULER } = fakeScheduler();
  const set = vi.spyOn(CALL_SCHEDULER.get(), "setQuestion");
  const res = await request("POST", "/v1/calls", { ...input, kind: "manual", supportsTaskQuestions: true }, { bindings });
  expect(res.status).toBe(201);
  const { callId, variables }: { callId: string; variables: CallVariables } = await res.json();
  const route = "/v1/calls/" + callId;
  async function finish(words: string, notes: object[] = []) {
    const response = await request("POST", route + "/finish" + support, {
      supportsOneOffPlans: true, supportsTaskQuestions: true, supportsPlacementRules: true,
      transcript: "キャラクター: " + variables.opening_line + "\n本人: " + words, noted: notes,
    }, { bindings });
    expect(response.status).toBe(200);
    const body: { items: CallItemRow[]; transcript: string } = await response.json();
    expect(body.transcript).toBe("");
    expect(body).not.toHaveProperty("call.day_question");
    return body.items;
  }
  const apply = async (rows: CallItemRow[]) => {
    const response = await request("POST", route + "/apply" + support, { acceptedIds: rows.map(r => r.id) }, { bindings });
    expect(response.status).toBe(200);
    return response.json<unknown>();
  };
  return { variables, finish, apply, set };
}

function undecided() {
  const state = server();
  state.task.due_at = null;
  state.task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "締切はいつ？", options: ["今日9時10分", "明日17時"] });
  return state;
}

it("通話で決めた締切は承認を待ち、同じ画面回答の再送でも二度書かない", async () => {
  const { task, db, effects, calls } = undecided();
  const q = await question();
  const { variables, finish, apply, set } = await begin();
  expect(variables.opening_line).toBe("「原稿」、締切の日は決まっとる？");
  expect(variables.question_text).toBe(variables.opening_line);
  const items = await finish("今日9時10分に決まった");
  expect(items).toMatchObject([{ item_group: "plan", accepted: null, detail: { taskId: task.id, dayAnswer: { id: q.id } } }]);
  expect(items[0]?.title).toContain("9時10分");
  expect(await finish("今日9時10分に決まった")).toEqual(items);
  expect(task.due_at).toBeNull();
  expect(JSON.stringify(calls)).not.toMatch(/キャラクター:|今日9時10分に決まった|明日17時/u);
  expect(db.mock.calls.every(([url]) => !url.host.includes("openai"))).toBe(true);
  for (let i = 0; i < 2; i++) expect(await apply(items)).toMatchObject({ applied: 1 });
  expect(task.due_at).toBe(new Date(instant("09:10")).toISOString());
  expect(set).toHaveBeenLastCalledWith(0, expect.any(Number));
  expect((await answer(q, "due-" + String(Date.parse(instant("09:10"))))).status).toBe(200);
  expect(effects).toHaveLength(1);
});

it("締切の問いには日だけでも答えられ、時刻を聞き足さずに承認を待つ", async () => {
  const { task, effects, db } = undecided();
  const { finish, apply } = await begin();
  const items = await finish("明日まで");
  expect(items).toMatchObject([{ item_group: "plan", accepted: null, detail: {
    dayAnswer: { effect: { task: { id: task.id, due_at: "2026-12-08T14:59:00.000Z" } } },
  } }]);
  expect(items[0]?.title).toContain("12月8日");
  expect(items[0]?.title).not.toMatch(/23時|23:59/u);
  expect(task.due_at).toBeNull();
  expect(effects).toEqual([]);
  expect(db.mock.calls.every(([url]) => !url.host.includes("openai"))).toBe(true);
  await apply(items);
  expect(task.due_at).toBe("2026-12-08T14:59:00.000Z");
});

it.each(["まだ決まってない", "明日午後かな", "明日までかも", "明日までに相談する", "明日まで\n本人: その日は無理", "やっぱり切るね", ""])("途中終了・未確定「%s」のときは相手のメモからも締切を作らない", async words => {
  const { task, effects } = undecided();
  const { finish } = await begin();
  expect(await finish(words, [{ group: "plan", title: task.title, dueAt: instant("09:10") }])).toEqual([]);
  expect(task.due_at).toBeNull();
  expect(effects).toEqual([]);
});

it("不足への相談で選択肢以外の締切が決まった場合も、承認した日時に合わせる", async () => {
  const { task, node, history } = server();
  history.previous.set(task.id, { outlook: "tight" });
  task.due_at = instant("09:50");
  Object.assign(node, { minutes: 55, minutes_source: "table", splittable: true });
  const { finish, apply } = await begin({ ...day, future: { through: "2026-12-10", busy: [] } });
  const items = await finish("締切を相談して明日17時に決まった");
  expect(task.due_at).toBe(instant("09:50"));
  await apply(items);
  expect(task.due_at).toBe("2026-12-08T08:00:00.000Z");
});

it.each(["はい、そこは空けといて。", "会議が30分延びたから、そこは空けといて"])("文脈は通話の承認後にだけ確定し、端末に入れる時間帯を返す %#", async words => {
  const structured = { start: new Date(instant("09:05")).toISOString(), end: new Date(instant("10:00")).toISOString() };
  const pending = context("commitment", structured);
  server([pending]);
  const { finish, apply } = await begin();
  const items = await finish(words);
  expect(items[0]?.title).toBe("この時間を空ける");
  expect(pending.status).toBe("pending");
  expect(await apply(items)).toMatchObject({ applied: 1, contextId: pending.id, structured });
  expect(pending.status).toBe("accepted");
});

it.each(["そうする", "空けて\n本人: 今は話せない", "空けて\n本人: いや、やっぱり", ""])(
  "1問だけの通話で保留したらメモからも承認項目を作らず、次の作業を勧めない %#", async words => {
    const pending = context("commitment", { start: instant("09:05"), end: instant("10:00") });
    const { effects, reviews, answers } = server([pending]);
    const { variables, finish, set } = await begin();
    set.mockClear();
    expect(variables.next_action).toBe("なし");
    expect(await finish(words, [{ group: "plan", title: "片付け", startAt: instant("09:05") }])).toEqual([]);
    expect(pending.status).toBe("pending");
    expect({ effects, reviews, answers }).toEqual({ effects: [], reviews: [], answers: [] });
    expect(set).not.toHaveBeenCalled();
  },
);

it("空けた時間を端末に置けない旧版には承認させず、質問を残す", async () => {
  const pending = context("commitment", { start: new Date(instant("09:05")).toISOString(), end: new Date(instant("10:00")).toISOString() });
  server([pending]);
  const { finish } = await begin(day, "?supportsMemoryChanges=true&supportsMissedCalls=true&supportsEveningShifts=true");
  expect(await finish("空けて")).toEqual([]);
  expect(pending.status).toBe("pending");
  expect((await question()).topic).toBe("context");
});

it("夕方の予定は端末の確認だけに返し、通話の保存には時刻も本文も残さない", async () => {
  const { reviews, calls, answers, effects } = server();
  const input = { ...day, now: instant("16:59") };
  const { finish } = await begin(input);
  const items = await finish("予定がある");
  expect(items).toMatchObject([{ item_group: "plan", detail: {
    startAt: new Date(instant("17:00")).toISOString(), oneOff: { endAt: new Date(instant("18:00")).toISOString() },
  } }]);
  expect(await finish("予定がある")).toEqual(items);
  expect(reviews).toEqual([]);
  expect(effects).toEqual([{}]);
  const saved = JSON.stringify({ answers, question: calls[0]?.day_question, effects });
  expect(saved).not.toMatch(/17時|18時|T08:00|T09:00|busy|本人:|予定がある/u);
  for (const time of ["17:00", "18:00"]) expect(saved).not.toContain(String(Date.parse(instant(time))));
  expect((await readPlan(input)).decision.question).toBeUndefined();
});

it("夕方の枠を空けてほしい依頼は、読み上げた時間帯だけを端末の確認に出す", async () => {
  const { reviews, calls, answers } = server();
  const { finish } = await begin({ ...day, now: instant("16:59") });
  const items = await finish("片付けが長引くから、そこは空けといてほしい");
  expect(items).toMatchObject([{ item_group: "plan", accepted: null, detail: {
    startAt: new Date(instant("17:00")).toISOString(), oneOff: { endAt: new Date(instant("18:00")).toISOString() },
  } }]);
  expect(reviews).toEqual([]);
  expect(JSON.stringify({ calls, answers })).not.toMatch(/片付け|17時|18時/u);
});

it("別の日の予定を今日の夕方に当てはめず、質問も消さない", async () => {
  const { reviews, answers, effects } = server();
  const input = { ...day, now: instant("16:59") };
  const { finish } = await begin(input);
  expect(await finish("明日は予定がある")).toEqual([]);
  expect({ reviews, answers, effects }).toEqual({ reviews: [], answers: [], effects: [] });
  expect((await readPlan(input)).decision.question?.topic).toBe("evening");
});

it.each(["量", "工程", "下準備", "開始指定"] as const)("%s もカードと同じ結果を伝え、確認後の計画でその変化が起きる", async kind => {
  const state = server();
  const { task, node, profile, tasks, grants, effects, answers } = state;
  let input: object = day;
  let speech: string;
  let effect: object;
  let expected: string;
  let originalShortage: number | undefined;
  if (kind === "量") {
    Object.assign(task, { kind: "slides", due_at: null, quantity: 20 });
    const parent = fakeNode(task, "本文", { is_action: false, phase_key: "build" });
    Object.assign(node, { parent_id: parent.id, minutes: 95, minutes_source: "table", demand_cognitive: 1, demand_physical: 1 });
    fakeNode(task, "提出", { minutes: 10, minutes_source: "stated" });
    task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "何枚？", options: ["4枚", "20枚"] });
    input = { ...day, events: [{ title: "", start: instant("09:45"), end: instant("23:59") }] };
    speech = "4枚でお願いします";
    effect = { task: { quantity: 4 } };
    expected = "次は「下書き」になる。";
  } else if (kind === "工程") {
    const other = fakeNode(task, "資料を集める", { minutes: 15, minutes_source: "table" });
    task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "どこから？", options: ["下書きから", "資料集めから"] });
    speech = "資料集めから";
    effect = { task: { nodes: [{ id: other.id, position: 0 }, { id: node.id, position: 1 }] } };
    expected = "次は「資料を集める」になる。";
  } else {
    task.due_at = instant("09:50");
    input = { ...day, future: { through: "2026-12-10", busy: [] } };
    Object.assign(node, { minutes: 55, minutes_source: "table", splittable: true, ai_assist: "prep" });
    if (kind === "下準備") {
      profile.ai_consent_version = "ai-v2";
      profile.ai_consent_at = day.now;
      grants.push({ id: crypto.randomUUID() });
      speech = "下準備をAIに任せて";
      effect = { task: { nodes: [{ id: node.id, prep_requested: true }] } };
    } else {
      node.minutes = 40;
      const later = taskRow({ title: "棚の整理", load: "light", planned_at: day.now });
      fakeNode(later, "棚を拭く", { minutes: 20, minutes_source: "table" });
      tasks.push(later);
      speech = "棚の整理を後に回す";
      effect = { task: { id: later.id, planned_at: null } };
    }
    const before = (await readPlan(input)).decision.outlooks.find(row => row.taskId === task.id);
    expect(before?.shortageMinutes).toBeGreaterThan(0);
    originalShortage = before?.shortageMinutes;
    state.history.previous.set(task.id, { outlook: "tight" });
    expected = kind === "下準備" ? "計画はそのまま。" : "「原稿」の不足が" + String(originalShortage) + "分から0分に変わる。";
  }
  const q = await question(input);
  if (originalShortage) state.history.previous.set(task.id, { outlook: "tight" });
  const { variables, finish, apply } = await begin(input);
  const line = kind === "量" ? "「原稿」は20枚の案でええ？" : kind === "工程" ? "「下書き」からでええ？"
    : `「原稿」、余裕をみると締切までに${String(originalShortage)}分足りん見込み。どうしよか？`;
  expect(variables.opening_line).toBe(line);
  expect(variables.question_text).toBe(line);
  expect(JSON.parse(variables.question_options)).toEqual(q.options.map(({ label, outcome }) => ({ label, outcome })));
  const items = await finish(speech);
  expect(effects).toEqual([]);
  expect(items).toHaveLength(1);
  expect(await apply(items)).toHaveProperty("answered", 1);
  expect(effects).toMatchObject([effect]);
  const choices = await Promise.all(q.options.map(async o => ({ ...o, hash: await optionHash(q.id, o.id) })));
  expect(choices.find(o => o.hash === answers[0]?.option_hash)?.outcome).toBe(expected);
  const after = await readPlan(input);
  if (kind === "量" || kind === "工程") {
    expect(expected).toBe("次は「" + String(after.nextAction?.title) + "」になる。");
  } else if (kind === "下準備") {
    expect(after.decision.outlooks.find(o => o.taskId === task.id)).toMatchObject({
      remainingMinutes: 55, shortageMinutes: originalShortage,
    });
  } else expect(after.decision.outlooks.find(o => o.taskId === task.id)?.shortageMinutes).toBe(0);
  expect(after.decision.question?.id).not.toBe(q.id);
});
