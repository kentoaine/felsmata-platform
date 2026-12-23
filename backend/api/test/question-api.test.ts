import { afterEach, expect, it, vi } from "vitest";
import { answer, context, day, question, readPlan, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

const start = new Date(instant("09:05")).toISOString(), end = new Date(instant("10:00")).toISOString();
const preference = { contextKind: "time", context: { startMinute: 540, endMinute: 600, load: "any", stance: "avoid", weekdays: null } };

it.each([
  ["routine", { weekdays: [2], startMinute: 545, endMinute: 600 }],
  ["commitment", { start, end }],
  ["preference", preference],
] as const)("%s の受理は試算どおりに開始を移し、再送しても1回分", async (kind, structured) => {
  const item = context(kind, structured);
  const { effects } = server([item]);
  const q = await question();
  expect(q.topic).toBe("context");
  expect(q.options[0]?.outcome).toBe("「下書き」の開始が9時から10時に移る。");
  for (let i = 0; i < 2; i++) {
    const res = await answer(q, "accept");
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    expect(body).toMatchObject({ plan: { decision: { blocks: [{ start: Date.parse(end) }] } } });
    if (!i) expect(body).toHaveProperty("changed", q.options[0]?.outcome);
    if (kind === "preference") expect(body).not.toHaveProperty("structured");
    else expect(body).toHaveProperty("structured", structured);
  }
  expect((await answer(q, "decline")).status).toBe(409);
  expect(effects).toEqual([{ context: { id: item.id, accept: true } }]);
  expect((await readPlan()).decision.question).toBeUndefined();
});

it("夕方の答えで動く枠は端末へ返すだけで、予定の中身も時刻も回答記録に入れない", async () => {
  const { answers, effects } = server();
  const input = { ...day, now: instant("16:59") };
  const q = await question(input);
  expect(q.topic).toBe("evening");
  const option = q.options[0];
  if (!option) throw new Error("選択肢がない");
  const at = new Date(instant("17:00")).toISOString(), until = new Date(instant("18:00")).toISOString();
  expect(option.outcome).toContain("18時");
  const res = await answer(q, option.id, input);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    plan: { decision: { blocks: [{ start: Date.parse(until) }] } }, changed: option.outcome, structured: { start: at, end: until },
  });
  expect(await (await answer(q, option.id, input)).json()).toHaveProperty("structured", { start: at, end: until });
  expect(effects).toEqual([{}]);
  expect(answers).toHaveLength(1);
  expect(answers[0]?.question_id).toBe("evening-2026-12-07");
  expect(answers[0]?.option_hash).toMatch(/^[0-9a-f]{64}$/u);
  expect((await readPlan(input)).decision.question).toBeUndefined();
});

it("候補が消えた後と存在しない答えは409、断った用件は繰り返さない", async () => {
  const item = context("commitment", { start, end });
  const { effects } = server([item]);
  const q = await question();
  expect((await answer(q, "accept", { ...day, now: instant("09:05") })).status).toBe(409);
  expect((await answer(q, "other")).status).toBe(409);
  const res = await answer(q, "decline");
  expect(await res.json()).toMatchObject({ changed: "計画はそのまま。", plan: { nextAction: { start: Date.parse(day.now) } } });
  expect(effects).toEqual([{ context: { id: item.id, accept: false } }]);
  expect((await readPlan()).decision.question).toBeUndefined();
});

it("候補が増えても1回の計画で同じ回数だけ読み、実際の配置だけを書き込む", async () => {
  const items = [context("commitment", { start, end })];
  const { db } = server(items);
  await question();
  const paths = () => db.mock.calls.map(([url, init]) => [url.pathname, init.method]);
  const first = paths();
  db.mockClear();
  for (let i = 0; i < 12; i++) items.push(context("commitment", { start, end }));
  await question();
  expect(paths()).toEqual(first);
  expect(paths().filter(([, method]) => method !== "GET")).toEqual([
    ["/rest/v1/rpc/fm_action_actuals", "POST"], ["/rest/v1/rpc/fm_record_day_decision", "POST"],
  ]);
});
