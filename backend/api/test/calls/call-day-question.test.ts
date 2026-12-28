import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { CallVariables } from "../../src/calls/call-context";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import type { DayPlan } from "../../src/planning/day-plan";
import { fakeScheduler } from "./scheduling/fake-scheduler";
import { request } from "../groups/group-request";
import { answer, context, day, question, server } from "../planning/question-api";
import { fakeNode } from "../tasks/fake-task-tree";
import { consented } from "../tasks/task-tree-api";
import { instant } from "../planning/student-day";

afterEach(() => { vi.unstubAllGlobals(); });

async function start(kind: string, input: object = day) {
  const { bindings } = fakeScheduler();
  const res = await request("POST", "/v1/calls", { kind, ...input, supportsTaskQuestions: true }, { bindings });
  expect(res.status).toBe(201);
  const call: { decision: DayPlan["decision"]; variables: CallVariables } = await res.json();
  return call;
}

it("通話で進捗を先に聞かず、本人が確認した一歩だけを同意中の通話に渡す", async () => {
  const { task, node, profile, history } = server();
  Object.assign(profile, consented);
  const other = fakeNode(task, "仕上げ", { minutes: 20, minutes_source: "stated" });
  task.due_at = instant("09:40");
  const before = await start("manual");
  expect(before.decision.question).toBeUndefined();
  expect(history.asked).toEqual([]);
  const q = await question();
  expect(q.topic).toBe("progress");
  expect((await answer(q, "done")).status).toBe(200);
  const chosen = node.done_at ? node : other;
  const note = chosen.title + "は12/7にできたと確認済み";
  const reply = await start("evening");
  expect(reply.variables.call_brief).toContain(note);
  expect(reply.variables.opening_line).not.toContain("進んだ");
  expect(reply.variables.question_text).toBe("なし");
  profile.ai_consent_at = null;
  expect((await start("manual")).variables.call_brief).not.toContain(note);
});

it.each(["morning", "evening", "manual", "checkin", "nudge"])("旧端末の %s で画面と同じ1問を出したときだけ、その選択肢を返す", async kind => {
  const item = context("commitment", { start: instant("09:05"), end: instant("10:00") });
  const { db } = server([item]);
  const q = await question();
  const { decision, variables } = await start(kind);
  expect(decision.question).toEqual(q);
  expect(variables.opening_line).toBe("今日の9時5分から10時は空けとく？");
  expect(variables.question_text).toBe(variables.opening_line);
  expect(JSON.stringify(variables)).not.toContain(item.statement);
  expect(variables.proposed_plan).toBe("なし");
  expect(variables.call_goal).toContain("1つだけ確かめる");
  expect(JSON.parse(variables.question_options)).toEqual(q.options.map(({ label, outcome }) => ({ label, outcome })));
  expect(JSON.stringify(variables)).not.toContain(item.id);
  expect(variables.call_goal).not.toMatch(/何個|進まなかった|出られなかった|何時から|相談|振り返り/u);
  expect(db.mock.calls.filter(([url]) => url.pathname.endsWith("/fm_task_questions") || url.host === "api.typesafe.ai")).toEqual([]);
  const prompt = readFileSync(join(import.meta.dirname, "../../../agent/system-prompt.md"), "utf8");
  const fields = [...prompt.matchAll(/\{\{(\w+)\}\}/gu)].map(match => match[1]);
  expect(new Set(Object.keys(variables))).toEqual(new Set([...fields, "opening_line", "secret__call_token", "secret__call_id"]));
});

it("本人発信では検査済みの次の一歩を提案し、休む時は別の作業を割り込ませない", async () => {
  server();
  const { variables } = await start("manual");
  expect(variables.call_goal).toContain("本人が別の話を始めたらそちらを優先する");
  expect(variables.call_goal).toContain("ほかの用件は尋ねない");
  expect(variables.opening_line).toBe("「下書き」、今から20分でどう？");
  expect(variables.next_action).toContain("「下書き」");
  expect(variables.next_action).toContain("20分");
  expect(variables.question_text).toBe("なし");
  expect(JSON.parse(variables.question_options)).toEqual([]);
  const rest = await start("manual", { ...day, tiredAt: day.now });
  expect(rest.decision.next.kind).toBe("rest");
  expect(rest.variables.next_action).not.toContain("下書き");
  expect(rest.variables.next_action).toContain("休");
});

it("作業がない日は話すことも次の一歩も無理に作らない", async () => {
  server().tasks.length = 0;
  const { decision, variables } = await start("manual");
  expect(decision.next.kind).toBe("clear");
  expect(variables.opening_line).toMatch(/0件.*足すもんある？$/u);
  expect(variables.next_action).toBe("なし");
  expect(variables.question_text).toBe("なし");
});

it("今は無理と返した固定開始を、通話でもすぐに読み上げない", async () => {
  const { task, node } = server();
  task.planned_at = instant("09:05");
  const input = { ...day, declined: [{ actionId: node.id, until: instant("10:00") }] };
  const { variables } = await start("manual", input);
  expect(variables.open_tasks).toContain("今は見送り");
  expect(variables.open_tasks).not.toMatch(/09:05|今日はここまで|次は「下書き」/u);
  expect(variables.next_action).toBe("なし");
  expect(variables.proposed_plan).not.toContain("下書き");
  const later = await start("manual", { ...input, now: instant("10:01") });
  expect(later.variables.open_tasks).not.toContain("見送り");
  expect(later.variables.next_action).not.toContain("09:05");
  expect(later.variables.open_tasks).toContain("次は「下書き」");
});

it("休止中の一歩を通話で勧めず、日付だけの締切と次の仮置きを区別する", async () => {
  const { task, node } = server();
  task.due_at = "2026-12-08T23:59:00+09:00";
  task.planned_at = instant("16:00");
  const input = { ...day, declined: [{ actionId: node.id, until: "2026-12-08T04:00:00+09:00" }],
    future: { through: "2026-12-10", busy: [] } };
  const { variables } = await start("manual", input);
  expect(variables.next_action).toBe("なし");
  expect(variables.open_tasks).toContain("今日はここまで");
  expect(variables.open_tasks).toContain("次の仮置き 12/8");
  expect(variables.open_tasks).not.toMatch(/16:00|次は「下書き」/u);
  expect(variables.deadline_risk).not.toMatch(/原稿|不足/u);
});

it("複数週の計画で、本人の途中記録と未着の下準備を引き継ぐ。未取得の週を断言しない", async () => {
  const { task, node, profile } = server();
  task.due_at = "2027-01-12T18:00:00+09:00";
  node.progress_percent = 50;
  node.prep_requested = true;
  Object.assign(profile, { ai_consent_at: day.now, ai_consent_version: AI_CONSENT_VERSION });
  const input = { ...day, future: { through: "2026-12-15", busy: [] } };
  const { variables } = await start("manual", input);
  expect(variables.open_tasks).toContain("下書き」・本人の記録50%");
  expect(variables.open_tasks).toContain("下準備は依頼済み・未着");
  expect(variables.open_tasks).toContain("締切までの予定は未取得");
  expect(variables.open_tasks).not.toContain(node.id);
  Object.assign(task, { fm_task_preparations: [{ node_id: node.id }] });
  const loaded = await start("manual", { ...day, future: { through: "2027-01-14", busy: [] } });
  expect(loaded.variables.open_tasks).toContain("下準備が到着・作業は未完了");
  expect(loaded.variables.open_tasks).not.toMatch(/未取得|未着/u);
  Object.assign(profile, { ai_consent_at: null, ai_consent_version: null });
  const revoked = await start("manual", input);
  expect(revoked.variables.open_tasks).not.toContain("下準備");
});
