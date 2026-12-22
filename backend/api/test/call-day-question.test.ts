import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { CallVariables } from "../src/call-context";
import type { DayPlan } from "../src/day-plan";
import { fakeScheduler } from "./fake-scheduler";
import { request } from "./group-request";
import { context, day, question, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

async function start(kind: string, input: object = day) {
  const { bindings } = fakeScheduler();
  const res = await request("POST", "/v1/calls", { kind, ...input, supportsTaskQuestions: true }, { bindings });
  expect(res.status).toBe(201);
  const call: { decision: DayPlan["decision"]; variables: CallVariables } = await res.json();
  return call;
}

it.each(["morning", "evening", "manual", "checkin", "nudge"])("%s の用件と結果は画面と同じ1問だけ", async kind => {
  const item = context("commitment", { start: instant("09:05"), end: instant("10:00") });
  const { db } = server([item]);
  const q = await question();
  const { decision, variables } = await start(kind);
  expect(decision.question).toEqual(q);
  expect(variables.opening_line).toBe(q.text);
  expect(variables.question_text).toBe(q.text);
  expect(variables.call_goal).toContain("1つだけ確かめる");
  expect(JSON.parse(variables.question_options)).toEqual(q.options.map(({ label, outcome }) => ({ label, outcome })));
  expect(JSON.stringify(variables)).not.toContain(item.id);
  expect(variables.call_goal).not.toMatch(/何個|進まなかった|出られなかった|何時から|相談|振り返り/u);
  expect(db.mock.calls.filter(([url]) => url.pathname.endsWith("/fm_task_questions") || url.host === "api.typesafe.ai")).toEqual([]);
  const prompt = readFileSync(join(import.meta.dirname, "../../agent/system-prompt.md"), "utf8");
  const fields = [...prompt.matchAll(/\{\{(\w+)\}\}/gu)].map(match => match[1]);
  expect(new Set(Object.keys(variables))).toEqual(new Set([...fields, "opening_line"]));
});

it("聞き役の最後の一歩は実際の next だけで、休む時は別の作業を割り込ませない", async () => {
  server();
  const { variables } = await start("manual");
  expect(variables.call_goal).toContain("頭の中を話す");
  expect(variables.opening_line).not.toMatch(/[?？]|下書き|始め|何個/u);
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
  expect(variables.opening_line).not.toMatch(/[?？]/u);
  expect(variables.next_action).toBe("なし");
  expect(variables.question_text).toBe("なし");
});
