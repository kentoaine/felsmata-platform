import { afterEach, expect, it, vi } from "vitest";
import type { DayPlan } from "../../src/planning/day-plan";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeDb, request, userId } from "../groups/group-request";
import { fakeNode } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";

const now = "2026-12-23T09:00:00+09:00";
const evening = { weekdays: [3, 5], startMinute: 1080, endMinute: 1320 };
const late = { contextKind: "time", context: { startMinute: 840, endMinute: 900, weekdays: null, stance: "suits", load: "heavy" } } as const;
const item = (kind: string, statement: string, structured: object) => ({
  id: crypto.randomUUID(), kind, statement, basis: "user_said", evidence: null, source: "mcp", source_label: "普段の AI",
  structured, status: "pending", expires_at: null,
});

afterEach(() => { vi.unstubAllGlobals(); });

/** 受理したときに記憶へ写す動きは SQL のテストで確かめ、ここではその結果だけを再現する。 */
function server() {
  const task = taskRow({ title: "原稿", load: "heavy", due_at: "2026-12-23T19:00:00+09:00" });
  fakeNode(task, "構成を書く");
  const items = [item("routine", "火・木の夜はバイト", evening), item("preference", "昼すぎに集中しやすい", late)] as const;
  const memories: object[] = [];
  fakeDb().mockImplementation((url, init) => {
    const query = url.searchParams;
    if (url.origin === "https://api.elevenlabs.io") return Response.json({ token: "" });
    switch (url.pathname.replace("/rest/v1/", "")) {
      case "fm_profiles": return Response.json([{
        user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
        morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
      }]);
      case "fm_tasks": return Response.json([task]);
      case "fm_context_items": return Response.json(items.filter(row => query.get("id") === `eq.${row.id}`));
      case "rpc/fm_reply_context":
        memories.push({
          id: crypto.randomUUID(), kind: "long", body: items[1].statement, expires_at: null, created_at: now,
          context_kind: late.contextKind, context: late.context,
        });
        return Response.json({ ...items[1], status: "accepted" });
      case "fm_memories": return Response.json(query.has("context_kind") ? memories : []);
      case "fm_calls": return Response.json(init.method === "GET" ? [] : [{
        id: crypto.randomUUID(), kind: "morning", conversation_id: null, started_at: now, ended_at: null, summary: "",
      }]);
      default: return Response.json([]);
    }
  });
  const start = async () => {
    const input = { now, events: [], rest: "usual", dayStart: "2026-12-23T05:00:00+09:00" };
    const plan = await request("POST", "/v1/plan/today", input);
    expect(plan.status).toBe(200);
    const call = await request("POST", "/v1/calls", { ...input, kind: "morning" }, fakeScheduler());
    expect(call.status).toBe(201);
    const result = await plan.json<DayPlan>();
    const spoken = await call.json<Pick<DayPlan, "decision">>();
    expect(spoken.decision).toEqual(result.decision);
    return { first: result.nextAction?.start, decision: result.decision, call: JSON.stringify(spoken) };
  };
  return { start, preference: items[1] };
}

it("AI から受け取った前提は、受理するまで計画にも通話にも出ず、受理すると効く", async () => {
  const { start, preference } = server();
  const before = await start();
  expect(before.first).toBe(Date.parse(now));
  expect((await start()).decision).toEqual(before.decision);
  expect(before.call).not.toMatch(/バイト|昼すぎに集中/u);
  expect((await request("POST", `/v1/context/${preference.id}/reply`, { accept: true })).status).toBe(200);
  const after = await start();
  expect(after.first).toBe(Date.parse("2026-12-23T14:00:00+09:00"));
  expect(after.decision.blocks[0]?.reasons).toContainEqual({ kind: "suits_time" });
  expect(after.call).toContain("昼すぎに集中しやすい");
  expect(after.call).toContain("次は14:00");
  expect(after.call).not.toContain("バイト");
});
