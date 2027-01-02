import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { adjustSlots, expected, proposal } from "../../src/planning/day-proposals";
import { request } from "../groups/group-request";
import { day, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const base = "/v1/plan/today";
const bindings = { MORNING_DRAFT_ENABLED: "true" };
const post = (action: string, body: object) => request("POST", base + "/" + action, body, { bindings });
const draft = () => ({ operationId: crypto.randomUUID(), day });

function setup() {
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
      p_operation: z.uuid(), p_hash: z.string(), p_date: z.string(), p_action: z.string().optional(),
      p_snapshot: z.record(z.string(), z.unknown()).optional(),
    }).parse(JSON.parse(z.string().parse(init.body)));
    const { p_operation, p_hash, p_action, p_snapshot } = payload;
    const prior = receipts.get(p_operation);
    if (!p_action) return Response.json(prior
      ? { current: null, replay: prior.hash === p_hash ? prior.result : undefined, conflict: prior.hash !== p_hash }
      : { current });
    writes.push(p_action);
    const version = (current?.version ?? 0) + 1;
    current = z.object(proposal.shape).parse({ ...current, ...p_snapshot, version, date: payload.p_date, withdrawn: [],
      proposalId: current?.proposalId ?? crypto.randomUUID(),
      state: p_action === "approve" ? "approved" : p_action === "withdraw" ? "withdrawn" : "draft",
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
  expect((await post("approve", { ...draft(), expected: z.object(expected.shape).parse(first) })).status).toBe(409);
  const approve = { ...draft(), expected: z.object(expected.shape).parse(edited) };
  const saved = proposal.parse(await (await post("approve", approve)).json());
  expect(saved.state).toBe("approved");
  expect(await (await post("approve", approve)).json()).toEqual(saved);
  expect((await post("approve", { ...approve, day: { ...day, easeToday: true } })).status).toBe(409);
  expect((await post("withdraw", { operationId: crypto.randomUUID(), date: saved.date, expected: z.object(expected.shape).parse(saved) })).status).toBe(200);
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
  expect((await post("approve", { ...draft(), expected: target })).status).toBe(409);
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
