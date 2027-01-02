import { verifyDecision } from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { Db } from "../../src/db";
import { planningTask, type TaskWithTree } from "../../src/models";
import { prepareDay } from "../../src/planning/day-projection";
import type { SameLink } from "../../src/planning/same-work";
import { assembleDay, loadDay } from "../../src/planning/today";
import { env, userId } from "../groups/group-request";
import { fakeNode, project } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";
import { day, readPlan, server } from "./question-api";
import { instant, studentDay } from "./student-day";

afterEach(() => vi.unstubAllGlobals());

const future = { through: "2026-12-13", busy: [], calendarChecked: true };
function tree(count: number, minutes = 25, id: string = crypto.randomUUID()) {
  const task = taskRow({ id, due_at: "2026-12-13T17:00:00+09:00" });
  for (let i = 0; i < count; i++) fakeNode(task, "行動" + String(i), { minutes, minutes_source: "stated" });
  project(task);
  return task;
}

function link(a: TaskWithTree, b: TaskWithTree, i?: number): SameLink {
  return {
    kind: "same", state: "confirmed", from_missing: false, to_missing: false,
    from_task: a.id, to_task: b.id,
    from_node: i === undefined ? null : a.fm_task_nodes[i]?.id ?? null,
    to_node: i === undefined ? null : b.fm_task_nodes[i]?.id ?? null,
  };
}

function setup(open: TaskWithTree[], links: SameLink[], closed: TaskWithTree[] = []) {
  const { db, tasks } = server();
  tasks.splice(0, tasks.length, ...open);
  const original = db.getMockImplementation();
  if (!original) throw new Error("DB の代役がない");
  const counters = { reads: 0, failLinks: false, failClosed: false };
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_current_task_links")) {
      return counters.failLinks ? new Response(null, { status: 503 }) : Response.json(links);
    }
    if (url.pathname.endsWith("/fm_tasks") && url.searchParams.has("id")) {
      counters.reads++;
      return counters.failClosed ? new Response(null, { status: 503 }) : Response.json(closed);
    }
    return original(url, init);
  });
  const load = () => loadDay(new Db(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY), env, userId, { ...day, rest: "usual" });
  return { db, counters, load };
}

async function totals() {
  const plan = await readPlan({ ...day, future });
  expect(plan).not.toHaveProperty("sameLinks");
  expect(plan).not.toHaveProperty("counterparts");
  expect(plan).not.toHaveProperty("remainingActions");
  const spread = plan.spread ?? [];
  return [spread.length, spread.reduce((n, s) => n + s.remainingActions, 0), spread.reduce((n, s) => n + s.remainingMinutes, 0)];
}

it("Real-5 で確定した同一対応4件を計画に反映する 5/22/550 → 4/19/475 → 4/18/450", async () => {
  const small = tree(3), large = tree(8);
  const links: SameLink[] = [];
  const { db, counters } = setup([small, large, tree(5), tree(2), tree(4)], links);
  expect(await totals()).toEqual([5, 22, 550]);
  links.push(...[undefined, 0, 1, 2].map(i => link(small, large, i)));
  expect(await totals()).toEqual([4, 19, 475]);
  const first = large.fm_task_nodes[0];
  if (!first) throw new Error("行動がない");
  first.done_at = day.now;
  project(large);
  expect(await totals()).toEqual([4, 18, 450]);
  links.length = 0;
  expect(await totals()).toEqual([5, 21, 525]);
  expect(counters.reads).toBe(0);
  expect(db.mock.calls.find(([url]) => url.pathname.endsWith("/fm_current_task_links"))?.[0].search)
    .toContain("kind=eq.same&state=eq.confirmed&order=id");
});

it("省いた木で完了しても元の版と行動を変えず、残る木の実 ID と残数を将来指定なしで記録する", async () => {
  const a = tree(2), b = tree(3);
  const first = a.fm_task_nodes[0];
  if (!first) throw new Error("行動がない");
  first.done_at = day.now;
  project(a);
  const { db, load } = setup([a, b], [link(a, b, 0), link(a, b, 1)]);
  const input = await load();
  const before = structuredClone(input.tasks);
  const { tasks, callProjection } = await assembleDay(input, undefined, "call");
  expect(tasks).toEqual(before);
  expect(tasks.map(t => t.updated_at)).toEqual([a.updated_at, b.updated_at]);
  if (!callProjection) throw new Error("通話用の計画がない");
  expect(verifyDecision(callProjection.engine, callProjection)).toEqual([]);
  expect(callProjection.engine.tasks.map(t => t.actions.length)).toEqual([2]);
  await readPlan();
  const record = db.mock.calls.find(([url]) => url.pathname.endsWith("/fm_record_day_decision"))?.[1].body;
  if (typeof record !== "string") throw new Error("記録がない");
  const saved = z.object({
    p_placements: z.object({ task_id: z.uuid(), step_id: z.uuid() }).array(), p_outlooks: z.unknown().array(),
  }).parse(JSON.parse(record));
  expect(saved.p_outlooks).toMatchObject([{ task_id: b.id, remaining_actions: 2, remaining_minutes: 50 }]);
  expect(saved.p_placements.length).toBeGreaterThan(0);
  for (const row of saved.p_placements) {
    expect(row.task_id).toBe(b.id);
    expect(b.fm_task_nodes.slice(1).map(n => n.id)).toContain(row.step_id);
  }
});

it("完了した相手を必要な時だけ読み、行動単位とタスク単位を区別する。読めなければ元の計画を返す", async () => {
  const a = tree(2), b = tree(3);
  b.status = "done";
  b.completed_at = day.now;
  const links = [link(b, a, 0)];
  const { counters } = setup([a], links, [b]);
  expect(await totals()).toEqual([1, 1, 25]);
  links.splice(0, 1, link(a, b));
  expect(await totals()).toEqual([0, 0, 0]);
  counters.failClosed = true;
  expect(await totals()).toEqual([1, 2, 50]);
  counters.failLinks = true;
  expect(await totals()).toEqual([1, 2, 50]);
  expect(counters.reads).toBe(3);
});

function work(rows: TaskWithTree[], sameLinks: SameLink[], teamTaskIds?: Set<string>) {
  const tasks = rows.map(t => planningTask.parse(t));
  return prepareDay({ ...studentDay("09:00", "usual"), tasks, sameLinks, teamTaskIds }).tasks;
}

it("タスク同士の同一対応、一部だけの重なり、複数の木に分かれた対応ではまとめない", () => {
  const a = tree(2), b = tree(3), c = tree(3);
  expect(work([a, b], [link(a, b)])).toHaveLength(2);
  expect(work([a, b], [link(a, b, 0)])).toHaveLength(2);
  expect(work([a, b, c], [link(a, b, 0), link(a, c, 1)])).toHaveLength(3);
});

it("欠損、不明、未確定、ほかの関係は無視する", () => {
  const a = tree(1), b = tree(2);
  for (const patch of [{ from_missing: true }, { to_missing: true }, { state: "unknown" }, { state: "candidate" },
    { kind: "part" }, { kind: "before" }, { kind: "requires" }]) {
    expect(work([a, b], [{ ...link(a, b, 0), ...patch }])).toHaveLength(2);
  }
});

it("締切や開始を遅らせず、開始指定とチームのタスクを残す", () => {
  const a = tree(1), b = tree(2);
  const links = [link(a, b, 0)];
  a.due_at = instant("18:00");
  expect(work([a, b], links)).toHaveLength(2);
  b.due_at = null;
  expect(work([a, b], links)).toHaveLength(2);
  b.due_at = instant("17:00");
  expect(work([a, b], links).map(t => t.id)).toEqual([b.id]);
  a.due_at = null;
  expect(work([a, b], links)).toHaveLength(1);
  expect(work([a, b], links, new Set([a.id]))).toHaveLength(2);
  b.planned_at = instant("12:00");
  expect(work([a, b], links)).toHaveLength(2);
  b.planned_at = null;
  a.planned_at = instant("08:00");
  expect(work([a, b], links)).toHaveLength(2);
});

function permutations<T>(items: T[]): T[][] {
  return items.length ? items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map(rest => [item, ...rest])) : [[]];
}

it("同じ木と3件の連鎖でタスクと関係の全順列が同じ ID と最大見積もりになる", () => {
  const a = tree(1, 20, "00000000-0000-4000-8000-000000000001");
  const b = tree(1, 40, "00000000-0000-4000-8000-000000000002");
  const c = tree(1, 35, "00000000-0000-4000-8000-000000000003");
  for (const rows of [[a, b], [a, b, c]]) {
    const links = [link(a, b, 0), link(c, b, 0)].slice(0, rows.length - 1);
    const id = a.id;
    for (const order of permutations(rows)) {
      for (const edges of permutations(links)) {
        expect(work(order, edges)).toMatchObject([{ id, actions: [{ taskId: id, minutes: 40 }] }]);
      }
    }
  }
});

it("間の木を省いた連鎖でも端の完了を伝え、後続の前提から外す", () => {
  const a = tree(2), b = tree(1), c = tree(1);
  const [first, next] = a.fm_task_nodes;
  const last = c.fm_task_nodes[0];
  if (!first || !next || !last) throw new Error("行動がない");
  next.after_ids = [first.id];
  last.done_at = day.now;
  expect(work([b, a, c], [link(a, b, 0), link(b, c, 0)]))
    .toMatchObject([{ id: a.id, actions: [{ id: next.id, after: [] }] }]);
});
