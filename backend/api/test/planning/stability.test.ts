import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { day, readPlan, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

const today = "2026-12-07", tomorrow = "2026-12-08";
const at = (hour: string) => tomorrow + "T" + hour + ":00+09:00";

function proposed() {
  const state = server();
  const placement = {
    step_id: state.node.id, plan_date: today, placed_at: instant("10:30"), first_placed_at: instant("09:30"),
    planned_minutes: 20, outcome: "pending", part_index: 1, agreed: false,
  };
  state.history.placements.push(placement);
  return { ...state, placement };
}

it("取り下げ、過去、合意を除き、初回でなく直近に提示した開始を使う", async () => {
  const { placement, history } = proposed();
  history.placements.push({ ...placement, part_index: 2, outcome: "dropped" },
    { ...placement, part_index: 3, placed_at: instant("08:00") }, { ...placement, part_index: 4, agreed: true });
  const plan = await readPlan();
  expect(plan.nextAction?.start).toBe(Date.parse(instant("10:30")));
  expect(plan.decision.movedTentativeBlocks).toBe(0);
  const moved = await readPlan({ ...day, events: [{ start: instant("10:00"), end: instant("11:00") }] });
  expect(moved.nextAction?.start).not.toBe(plan.nextAction?.start);
  expect(moved.decision.movedTentativeBlocks).toBe(1);
});

it.each(["reaction", "partial", "agreement"])("開始済みの行動と合意は今日の移動に数えない %s", async kind => {
  const { task, node, history } = proposed();
  if (kind === "partial") node.progress_percent = 25;
  if (kind === "reaction") history.samples.push({
    task_id: task.id, action_id: node.id, at: instant("08:30"), kind: "started",
    active_seconds: null, load: "light", reason: null, place_kind: null,
  });
  if (kind === "agreement") task.planned_at = instant("10:00");
  const { decision, nextAction } = await readPlan();
  expect(nextAction?.start).toBe(Date.parse(kind === "agreement" ? instant("10:00") : day.now));
  expect(decision.movedTentativeBlocks).toBe(0);
});

it("今日に予定が増えても明日の配分の最初の開始を保ち、保存し直す", async () => {
  const { db, history, task, node } = server();
  task.due_at = at("17:00");
  history.assignments.push({ task_id: task.id, plan_date: tomorrow, actions: [{ action_id: node.id, starts_at: at("10:30") }] });
  const plan = await readPlan({ ...day, events: [{ start: day.now, end: instant("23:59") }],
    future: { busy: [], through: tomorrow, calendarChecked: true } });
  expect(plan.decision.blocks).toEqual([]);
  expect(plan.decision.movedTentativeBlocks).toBe(0);
  const saved = db.mock.calls.find(([url]) => url.pathname.endsWith("/rpc/fm_record_day_decision"));
  const body = z.object({ p_assignments: z.object({
    plan_date: z.string(), actions: z.object({ action_id: z.string(), starts_at: z.string() }).array(),
  }).array() }).parse(JSON.parse(z.string().parse(saved?.[1].body)));
  expect(body.p_assignments).toEqual([{ plan_date: tomorrow,
    actions: [{ action_id: node.id, starts_at: new Date(at("10:30")).toISOString() }] }]);
  const query = db.mock.calls.find(([url]) => url.pathname.endsWith("/fm_day_assignments"))?.[0].searchParams;
  expect(query?.get("status")).toBe("eq.active");
  expect(query?.getAll("plan_date")).toContain("lte." + tomorrow);
});

it("計画日が替わった最初の案は昨日の配分を引き継ぎ、今日の記録ができたらそちらを使う", async () => {
  const { task, node, history } = server();
  history.assignments.push({ task_id: task.id, plan_date: today, actions: [{ action_id: node.id, starts_at: instant("10:30") }] });
  expect((await readPlan()).nextAction?.start).toBe(Date.parse(instant("10:30")));
  history.placements.push({ step_id: node.id, plan_date: today, placed_at: instant("10:00"), first_placed_at: instant("10:00"),
    planned_minutes: 20, outcome: "pending", part_index: 1, agreed: false });
  const updated = await readPlan();
  expect(updated.nextAction?.start).toBe(Date.parse(instant("10:00")));
  expect(updated.decision.movedTentativeBlocks).toBe(0);
});

it("配分を読めなくても、今日の配置と進みの記録を使える", async () => {
  const { history, node } = proposed();
  history.assignments.push({ plan_date: tomorrow, actions: null });
  const plan = await readPlan({ ...day, future: { busy: [], through: tomorrow } });
  expect(plan.nextAction?.start).toBe(Date.parse(instant("10:30")));
  expect(plan.decision.progress).toMatchObject([{ actionId: node.id, state: "not_started" }]);
  expect(plan.decision.movedTentativeBlocks).toBe(0);
});
