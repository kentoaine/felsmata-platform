import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import { taskLinkInput } from "../../src/routes/task-links";
import { env, fakeDb, request, web } from "../groups/group-request";

afterEach(() => { vi.unstubAllGlobals(); });

const path = "/v1/task-links";
const version = "2027-01-02T10:00:00.123456+09:00";
const from = { taskId: crypto.randomUUID(), nodeId: crypto.randomUUID(), version };
const to = { taskId: crypto.randomUUID(), nodeId: null, version };
const operationId = crypto.randomUUID();
const before = { from, to, operationId, kind: "before", waitMinutes: 10, evidence: { source: "owner" } };
const claim = { occurrence: "1", outcomeId: "report", acceptance: "送信済み" };
const same = { operationId, kind: "same", from: { ...from, nodeId: null }, to,
  evidence: { source: "owner", from: claim, to: claim } };

describe("木をまたぐ関係の入力", () => {
  it("同一工程なら双方の範囲、本人の明言なら両側の3項目を要求する", () => {
    expect(taskLinkInput.safeParse(same).success).toBe(true);
    for (const field of Object.keys(claim)) {
      const evidence = { ...same.evidence, to: { ...claim, [field]: " " } };
      expect(taskLinkInput.safeParse({ ...same, evidence }).success).toBe(false);
    }
    const nodes = { ...same, from, to: { ...to, nodeId: crypto.randomUUID() } };
    expect(taskLinkInput.safeParse(nodes).success).toBe(false);
    const scoped = { ...claim, scope: "概要" };
    expect(taskLinkInput.safeParse({ ...nodes, evidence: { source: "owner", from: scoped, to: scoped } }).success).toBe(true);
  });
});

describe("本人の関係 API", () => {
  it("未認証・題名だけの同一視・推定の確定・自己参照を DB の手前で拒む", async () => {
    const db = fakeDb();
    expect((await app.request(path, { method: "POST" }, env)).status).toBe(401);
    for (const input of [{ ...same, evidence: { source: "owner", title: "報告" } },
      { ...same, evidence: { ...same.evidence, source: "model" } }, { ...same, from: to },
      { ...same, waitMinutes: 1 }, { ...before, userId: crypto.randomUUID() }]) {
      expect((await request("POST", path, input)).status).toBe(400);
    }
    expect(db).not.toHaveBeenCalled();
  });

  it("版と待ち時間を保持し、チーム Web に公開しない", async () => {
    const db = fakeDb("confirmed");
    const response = await request("POST", path, before, { origin: web });
    expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
    expect(await response.json()).toEqual({ id: operationId, state: "confirmed" });
    expect(db.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_add_task_link");
    const body = db.mock.calls[0]?.[1].body;
    if (typeof body !== "string") throw new Error("expected JSON");
    expect(JSON.parse(body)).toEqual({
      p_id: operationId, p_from_task: from.taskId, p_from_node: from.nodeId, p_from_version: version,
      p_to_task: to.taskId, p_to_node: null, p_to_version: version, p_evidence: before.evidence,
      p_wait_minutes: 10, p_kind: "before",
    });
  });

  it("候補、棄却、見つからない参照、循環、版の競合を区別する", async () => {
    fakeDb("candidate");
    expect(await (await request("POST", path, { ...same, evidence: { source: "suggestion" } })).json())
      .toEqual({ id: operationId, state: "candidate" });
    fakeDb("rejected");
    expect(await (await request("POST", path, same)).json()).toMatchObject({ state: "rejected", reason: "conflicting_fields" });
    for (const error of ["endpoint_not_found", "link_cycle", "task_changed", "expired", "link_conflict"]) {
      fakeDb(error);
      const response = await request("POST", path, before);
      expect(response.status).toBe(error === "endpoint_not_found" ? 404 : 409);
      expect(await response.json()).toEqual({ error });
    }
  });

  it("両方向を取得して根拠を端末に返さず、ID で解除する", async () => {
    const db = fakeDb([{ id: operationId, kind: "before", from_task: from.taskId, from_node: from.nodeId,
      state: "confirmed", prerequisite: "satisfied", from_missing: false, to_missing: false,
      from_version: version, to_task: to.taskId, to_node: null, to_version: version, wait_minutes: 10 }]);
    const response = await request("GET", "/v1/tasks/" + to.taskId + "/links");
    expect(await response.json()).toEqual({ links: [{ id: operationId, kind: "before", state: "confirmed", prerequisite: "satisfied",
      from: { ...from, missing: false }, to: { ...to, missing: false }, waitMinutes: 10 }] });
    expect(db.mock.calls[0]?.[0].searchParams.get("or")).toBe(`(from_task.eq.${to.taskId},to_task.eq.${to.taskId})`);
    fakeDb(true);
    expect((await request("DELETE", path + "/" + operationId)).status).toBe(204);
    fakeDb(false);
    expect((await request("DELETE", path + "/" + operationId)).status).toBe(404);
  });
});

it("削除された前提は欠損側と元の ID を返し、達成済みの前提と区別する", async () => {
  const db = fakeDb([{ id: operationId, kind: "requires", from_task: from.taskId, from_node: from.nodeId,
    state: "unknown", prerequisite: "unknown", from_missing: true, to_missing: false,
    from_version: version, to_task: to.taskId, to_node: null, to_version: version, wait_minutes: 0 }]);
  const response = await request("GET", "/v1/tasks/" + to.taskId + "/links");
  expect(db.mock.calls[0]?.[0].pathname).toBe("/rest/v1/fm_current_task_links");
  expect(await response.json()).toMatchObject({ links: [{ state: "unknown", prerequisite: "unknown",
    from: { ...from, missing: true }, to: { ...to, missing: false } }] });
});
