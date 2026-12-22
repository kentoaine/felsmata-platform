import { afterEach, expect, it, vi } from "vitest";
import type { CallVariables } from "../src/call-context";
import type { CallItemRow } from "../src/models";
import { fakeScheduler } from "./fake-scheduler";
import { request } from "./group-request";
import { answer, context, day, question, readPlan, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

async function begin(input: object = day) {
  const { bindings, CALL_SCHEDULER } = fakeScheduler();
  const set = vi.spyOn(CALL_SCHEDULER.get(), "setQuestion");
  const res = await request("POST", "/v1/calls", { ...input, kind: "manual", supportsTaskQuestions: true }, { bindings });
  expect(res.status).toBe(201);
  const { callId, variables }: { callId: string; variables: CallVariables } = await res.json();
  const route = "/v1/calls/" + callId;
  async function finish(words: string, notes: object[] = []) {
    const response = await request("POST", route + "/finish", {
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
    const response = await request("POST", route + "/apply", { acceptedIds: rows.map(r => r.id) }, { bindings });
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
  expect(variables.opening_line).toBe(q.text);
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

it.each(["まだ決まってない", "明日午後かな", "やっぱり切るね", ""])("途中終了・未確定「%s」のときは相手のメモからも締切を作らない", async words => {
  const { task, effects } = undecided();
  const { finish } = await begin();
  expect(await finish(words, [{ group: "plan", title: task.title, dueAt: instant("09:10") }])).toEqual([]);
  expect(task.due_at).toBeNull();
  expect(effects).toEqual([]);
});

it("不足への相談で選択肢以外の締切が決まった場合も、承認した日時に合わせる", async () => {
  const { task, node } = server();
  task.due_at = instant("09:50");
  Object.assign(node, { minutes: 55, minutes_source: "table", splittable: true });
  const { finish, apply } = await begin({ ...day, future: { through: "2026-12-10", busy: [] } });
  const items = await finish("締切を相談して明日17時に決まった");
  expect(task.due_at).toBe(instant("09:50"));
  await apply(items);
  expect(task.due_at).toBe("2026-12-08T08:00:00.000Z");
});

it("文脈は通話の承認後にだけ確定し、端末に入れる時間帯を返す", async () => {
  const structured = { start: new Date(instant("09:05")).toISOString(), end: new Date(instant("10:00")).toISOString() };
  const pending = context("commitment", structured);
  server([pending]);
  const { finish, apply } = await begin();
  const items = await finish("空けて");
  expect(pending.status).toBe("pending");
  expect(await apply(items)).toMatchObject({ applied: 1, structured });
  expect(pending.status).toBe("accepted");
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
