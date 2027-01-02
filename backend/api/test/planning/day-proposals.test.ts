import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { adjustSlots, expected, proposal } from "../../src/planning/day-proposals";
import { request } from "../groups/group-request";
import { day, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const base = "/v1/plan/today";
const dayStarts = vi.fn<(...args: unknown[]) => Promise<void>>();
const scheduler = { idFromName: (name: string) => name, get: () => ({ dayStarts }) };
const bindings = { MORNING_DRAFT_ENABLED: "true", CALL_SCHEDULER: scheduler };
const post = (action: string, body: object) => request("POST", base + "/" + action, body, { bindings });
const draft = () => ({ operationId: crypto.randomUUID(), day });

function setup() {
  dayStarts.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(instant("08:59")));
  const state = server();
  state.node.splittable = true;
  const original = state.db.getMockImplementation();
  if (!original) throw new Error("DB mock missing");
  let current: z.infer<typeof proposal> | null = null;
  const writes: string[] = [];
  const receipts = new Map<string, { hash: string; result: z.infer<typeof proposal> }>();
  state.db.mockImplementation((url, init) => {
    if (!url.pathname.endsWith("day_proposal")) return original(url, init);
    const payload = z.object({
      p_operation: z.uuid().nullable(), p_hash: z.string().nullable(), p_date: z.string(), p_action: z.string().optional(),
      p_snapshot: z.record(z.string(), z.unknown()).optional(),
    }).parse(JSON.parse(z.string().parse(init.body)));
    const { p_operation, p_hash, p_action, p_snapshot } = payload;
    if (!p_operation || !p_hash) return Response.json({ current });
    const prior = receipts.get(p_operation);
    if (!p_action) return Response.json(prior
      ? { current: null, replay: prior.hash === p_hash ? prior.result : undefined, conflict: prior.hash !== p_hash }
      : { current });
    writes.push(p_action);
    const version = (current?.version ?? 0) + 1;
    const taskId = p_snapshot?.taskId;
    const actionId = p_snapshot?.actionId;
    current = z.object(proposal.shape).parse({ ...current, ...p_snapshot, version, date: payload.p_date,
      withdrawn: actionId ? [actionId] : [], withdrawnTasks: taskId ? [taskId] : [],
      proposalId: current?.proposalId ?? crypto.randomUUID(),
      state: p_action === "approve" ? "approved" : p_action === "withdraw" && !taskId && !actionId ? "withdrawn" : "draft",
      approvedSlots: p_action === "approve" ? p_snapshot?.slots : [], approvedVersion: p_action === "approve" ? version : null });
    receipts.set(p_operation, { hash: p_hash, result: current });
    return Response.json(current);
  });
  return { ...state, writes };
}

it("初期無効。試算時に旧配置・着信を更新せず、試算だけでは承認されない", async () => {
  const { db, writes } = setup();
  expect((await request("POST", base + "/draft", draft())).status).toBe(404);
  const get = vi.fn();
  expect((await request("POST", base, day, { bindings: { ...bindings, CALL_SCHEDULER: { get } } })).status).toBe(200);
  expect(get).not.toHaveBeenCalled();
  expect(db.mock.calls.some(([url]) => url.pathname.endsWith("fm_record_day_decision"))).toBe(false);
  expect(writes).toEqual([]);
});

it("作業を短縮し、残量を維持して承認。再送・競合・撤回を区別する", async () => {
  const { writes, db } = setup();
  const create = draft();
  const first = proposal.parse(await (await post("draft", create)).json());
  const slot = first.slots[0];
  if (!slot) throw new Error("slot missing");
  expect(first.state).toBe("draft");
  const change = { kind: "shorten", slotId: slot.id, minutes: 10 };
  const edited = proposal.parse(await (await post("adjust", { ...draft(), expected: z.object(expected.shape).parse(first), change })).json());
  expect(edited.remainingMinutes).toBe(10);
  const stale = await post("approve", { ...draft(), expected: z.object(expected.shape).parse(first) });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ current: edited, changes: { proposal: true, inputs: false } });
  const approve = { ...draft(), expected: z.object(expected.shape).parse(edited) };
  const saved = proposal.parse(await (await post("approve", approve)).json());
  expect(saved.state).toBe("approved");
  expect(await (await post("approve", approve)).json()).toEqual(saved);
  expect((await post("approve", { ...approve, day: { ...day, easeToday: true } })).status).toBe(409);
  expect((await post("withdraw", { operationId: crypto.randomUUID(), date: saved.date, expected: z.object(expected.shape).parse(saved) })).status).toBe(200);
  expect(dayStarts.mock.calls.at(-1)?.[4]).toEqual({ all: true, actions: [], tasks: [] });
  expect(writes).toEqual(["draft", "adjust", "approve", "withdraw"]);
  expect(db.mock.calls.filter(([url]) => url.pathname.endsWith("fm_save_day_proposal"))
    .map(([, init]) => z.string().parse(init.body)).join("")).not.toMatch(/原稿|下書き|sleep|score/u);
});

it("保護帯と変更済みの入力を拒否し、DB 保存失敗を成功として返さない", async () => {
  const { task, writes, db } = setup();
  const first = proposal.parse(await (await post("draft", draft())).json());
  const target = z.object(expected.shape).parse(first);
  const move = { kind: "move", slotId: first.slots[0]?.id, start: instant("23:59") };
  expect((await post("adjust", { ...draft(), expected: target, change: move })).status).toBe(409);
  task.updated_at = instant("09:01");
  const changed = await post("approve", { ...draft(), expected: target });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({ current: first, changes: { proposal: false, inputs: true } });
  expect(writes).toEqual(["draft"]);
  db.mockImplementationOnce(() => Response.json({ current: first })).mockImplementationOnce(() => new Response(null, { status: 503 }));
  expect((await post("withdraw", { operationId: crypto.randomUUID(), date: first.date, expected: target })).status).toBe(502);
});

it("固定・開始済みの枠を動かさず、可動枠は元に戻せる", () => {
  const original = { id: "a", actionId: "a", taskId: "t", start: 100, end: 200, fixed: false };
  const change = { kind: "move", slotId: "a", start: instant("11:00") } as const;
  expect(() => adjustSlots([{ ...original, fixed: true }], [original], change, 0)).toThrow("protected_slot");
  expect(() => adjustSlots([original], [original], change, 100)).toThrow("protected_slot");
  const moved = adjustSlots([original], [original], change, 0);
  expect(adjustSlots([original], moved, { kind: "restore", slotId: "a" }, 0)).toEqual([original]);
});

it("機能を停止してもタスクを取り下げられ、同期失敗の再送は最新の承認枠だけを反映する", async () => {
  const { writes, task } = setup();
  const first = proposal.parse(await (await post("draft", draft())).json());
  expect(dayStarts.mock.calls.at(-1)?.slice(3)).toEqual([[], { all: false, actions: [], tasks: [] }]);
  const approve = { ...draft(), expected: z.object(expected.shape).parse(first) };
  const saved = proposal.parse(await (await post("approve", approve)).json());
  expect(dayStarts.mock.calls.at(-1)?.[3]).toMatchObject([{ taskId: task.id }]);
  const off = { bindings: { CALL_SCHEDULER: scheduler, MORNING_DRAFT_ENABLED: "false" } };
  const withdraw = { operationId: crypto.randomUUID(), taskId: task.id, date: saved.date,
    expected: z.object(expected.shape).parse(saved) };
  const path = base + "/withdraw";
  expect((await request("POST", path, { ...withdraw, actionId: crypto.randomUUID() }, off)).status).toBe(400);
  dayStarts.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
  expect((await request("POST", path, withdraw, off)).status).toBe(503);
  expect((await request("POST", path, withdraw, off)).status).toBe(200);
  expect(await (await post("approve", approve)).json()).toEqual(saved);
  const removed = { all: false, actions: [], tasks: [task.id] };
  expect(dayStarts).toHaveBeenCalledWith(saved.date, 2, withdraw.operationId, undefined, removed);
  expect(dayStarts.mock.calls.at(-1)).toEqual([saved.date, 3, approve.operationId, [], removed]);
  expect(writes).toEqual(["draft", "approve", "withdraw"]);
});

it("保存直前に別端末が更新したら再読込して版の差分を返す", async () => {
  const { db } = setup();
  const first = proposal.parse(await (await post("draft", draft())).json());
  const newer = { ...first, version: 2, state: "withdrawn", slots: [] };
  db.mockImplementationOnce(() => Response.json({ current: first }))
    .mockImplementationOnce(() => Response.json({ error: "proposal_changed" }))
    .mockImplementationOnce(() => Response.json({ current: newer }));
  const response = await post("withdraw", { operationId: crypto.randomUUID(), date: first.date,
    expected: z.object(expected.shape).parse(first) });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ current: newer, changes: { proposal: true, inputs: false } });
});

it("工程の取り下げでは保存前にその工程の所属を伝え、別の約束は保留しない", async () => {
  setup();
  const first = proposal.parse(await (await post("draft", draft())).json());
  const slot = first.slots[0];
  if (!slot) throw new Error("slot missing");
  const operationId = crypto.randomUUID();
  const response = await post("withdraw", { operationId, date: first.date, actionId: slot.actionId,
    expected: z.object(expected.shape).parse(first) });
  expect(response.status).toBe(200);
  expect(dayStarts).toHaveBeenCalledWith(first.date, 1, operationId, undefined, {
    all: false, tasks: [], actions: [slot.actionId], actionTasks: { [slot.actionId]: slot.taskId },
  });
});

it("影の検算は試算・仮案・保存内容・着手連絡を変えず、外部リクエストを増やさない", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const create = draft();
  const taskId = crypto.randomUUID();
  const nodeId = crypto.randomUUID();
  const proposalId = crypto.randomUUID();
  async function run(mode?: string) {
    const { db, task, node } = setup();
    task.id = node.task_id = taskId;
    node.id = nodeId;
    const options = { bindings: { ...bindings, DAY_HARNESS_MODE: mode } };
    const today = await request("POST", base, day, options);
    expect(today.status).toBe(200);
    expect(log).not.toHaveBeenCalled();
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(proposalId);
    const response = await request("POST", base + "/draft", create, options);
    expect(response.status).toBe(200);
    return {
      today: await today.text(), draft: await response.text(), starts: dayStarts.mock.calls.slice(),
      requests: db.mock.calls.map(([url, init]) => [url.href, init.method, init.body]),
    };
  }
  const baseline = await run();
  expect(await run("off")).toEqual(baseline);
  expect(await run("draft")).toEqual(baseline);
  expect(await run("unknown")).toEqual(baseline);
  expect(await run("shadow")).toEqual(baseline);
  expect(log.mock.calls).toEqual([[{ event: "day_harness_shadow", checks: [0, 0], outcome: "verified" }]]);
  log.mockClear().mockImplementationOnce(() => { throw new Error("trace unavailable"); });
  expect(await run("shadow")).toEqual(baseline);
});

it("影の設定だけでは有効にせず、再送・競合・調整・承認・取り下げで再実行しない", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  setup();
  const create = draft();
  const shadow = { DAY_HARNESS_MODE: "shadow" };
  expect((await request("POST", base + "/draft", create, { bindings: shadow })).status).toBe(404);
  expect(log).not.toHaveBeenCalled();
  const send = (action: string, body: object) => request("POST", base + "/" + action, body,
    { bindings: { ...bindings, ...shadow } });
  const first = proposal.parse(await (await send("draft", create)).json());
  expect(log).toHaveBeenCalledTimes(1);
  expect((await send("draft", create)).status).toBe(200);
  expect((await send("draft", draft())).status).toBe(409);
  const change = { kind: "shorten", slotId: first.slots[0]?.id, minutes: 10 };
  const target = z.object(expected.shape);
  const edited = proposal.parse(await (await send("adjust", { ...draft(), expected: target.parse(first), change })).json());
  const saved = proposal.parse(await (await send("approve", { ...draft(), expected: target.parse(edited) })).json());
  expect((await send("withdraw", { operationId: crypto.randomUUID(), date: saved.date, expected: target.parse(saved) })).status).toBe(200);
  expect(log).toHaveBeenCalledTimes(1);
});

it("同一候補を影で検算しても仮案・保存・着手連絡は同じで、再送では判定しない", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const create = draft();
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
  async function run(mode: string, enabled?: string, key?: string, fail = false) {
    const { db, tasks, task, node, profile } = setup();
    Object.assign(profile, { ai_consent_version: "ai-v3", ai_consent_at: instant("07:00") });
    task.id = node.task_id = ids[0];
    node.id = ids[1];
    const other = structuredClone(task);
    other.id = ids[2];
    other.planned_at = instant("12:30");
    Object.assign(other.fm_task_nodes[0] ?? {}, { id: ids[3], task_id: ids[2] });
    tasks.push(other);
    const original = db.getMockImplementation();
    if (!original) throw new Error("DB mock missing");
    let calls = 0;
    db.mockImplementation((url, init) => {
      if (url.hostname !== "api.typesafe.ai") return original(url, init);
      calls++;
      return fail ? Response.json({}) : Response.json({ model: "jev-1.13.0", answers: {
        sameWork: { type: "choice", choice: "yes", probabilities: { yes: 1, no: 0 }, confidence: 1 },
      } });
    });
    log.mockClear();
    const options = { bindings: { ...bindings, DAY_HARNESS_MODE: mode, DAY_TYPESAFE_ENABLED: enabled, TYPESAFE_API_KEY: key } };
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(ids[4]);
    const response = await request("POST", base + "/draft", create, options);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(await (await request("POST", base + "/draft", create, options)).text()).toBe(body);
    const writes = db.mock.calls.filter(([url]) => url.pathname.endsWith("fm_save_day_proposal")).map(([, init]) => init.body);
    const result = { body, writes, starts: dayStarts.mock.calls.slice() };
    return { result, calls, logs: log.mock.calls.slice() };
  }
  const baseline = await run("off");
  expect(await run("off", "true", "mock")).toEqual(baseline);
  const fixture = await run("shadow", undefined, "mock");
  expect(fixture.result).toEqual(baseline.result);
  expect(fixture.calls).toBe(0);
  expect(await run("shadow", "false", "mock")).toEqual(fixture);
  expect(await run("shadow", "true")).toEqual(fixture);
  for (const fail of [false, true]) {
    const shadow = await run("shadow", "true", "mock", fail);
    expect(shadow.result).toEqual(baseline.result);
    expect(shadow.calls).toBe(1);
    expect(shadow.logs).toEqual([[{ event: "day_harness_shadow", checks: [0, 0], outcome: "verified",
      jev: fail ? { calls: 1, gate: "candidate" } : { calls: 1, sameWork: 1, gate: "confirm" } }]]);
  }
});
