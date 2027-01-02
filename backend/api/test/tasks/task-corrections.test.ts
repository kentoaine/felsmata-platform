import { Hono } from "hono";
import { expect, it } from "vitest";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import { HttpError } from "../../src/http";
import { app } from "../../src/index";
import { taskCorrections } from "../../src/routes/task-corrections";

const operationId = crypto.randomUUID();
const factAt = "2026-12-12T04:00:00.123456Z";
const occurrence = "2026-12-15";
const target = { taskId: crypto.randomUUID(), version: factAt };
const other = { taskId: crypto.randomUUID(), version: "2026-12-11T12:00:00+09:00" };
const pair = { kind: "separate_pair", operationId, factAt, target, other };
const valueAt = "2026-12-15T10:00:00+09:00";
const schedule = { kind: "set_start", operationId, factAt, target, occurrence, valueAt };
const correctionId = crypto.randomUUID();

function client(response: unknown, status = 200) {
  const requests: { path: string; body: unknown }[] = [];
  const db = new Db("https://db.example.invalid", "", "", (url, init) => {
    requests.push({ path: new URL(url).pathname, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    return Promise.resolve(Response.json(response, { status }));
  });
  const api = new Hono<AppEnv>().use(async (c, next) => {
    c.set("db", db);
    await next();
  }).route("/", taskCorrections).onError((e, c) => {
    if (e instanceof HttpError) return c.json({ error: e.code }, e.status);
    throw e;
  });
  return {
    requests,
    post: (body: object) => api.request("/task-corrections", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
    get: (query = `taskId=${target.taskId}&occurrence=${occurrence}`) => api.request("/task-corrections?" + query),
  };
}

it("本人用の認証を通し、チーム Web には公開しない", async () => {
  for (const method of ["GET", "POST"]) {
    const response = await app.request("/v1/task-corrections", { method, headers: { Origin: "https://web.example.invalid" } },
      { BUTCHINGU_WEB_ORIGINS: "https://web.example.invalid" });
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});

it("別件の両端と版、回、操作 ID を同じ RPC に渡す", async () => {
  const nodeId = crypto.randomUUID();
  const otherNode = crypto.randomUUID();
  const api = client(correctionId);
  const response = await api.post({ ...pair, occurrence, target: { ...target, nodeId }, other: { ...other, nodeId: otherNode } });
  expect(await response.json()).toEqual({ id: correctionId });
  expect(api.requests).toEqual([{ path: "/rest/v1/rpc/fm_record_task_correction", body: {
    p_operation_id: operationId, p_kind: pair.kind, p_fact_at: factAt, p_occurrence: occurrence,
    p_task_id: target.taskId, p_task_version: target.version, p_node_id: nodeId,
    p_other_task_id: other.taskId, p_other_version: other.version, p_other_node_id: otherNode,
  } }]);
});

it.each(["set_start", "set_deadline"])("単発の訂正と元 ID を指す解除を追記する %s", async kind => {
  const api = client(correctionId);
  expect((await api.post({ ...schedule, kind })).status).toBe(200);
  const undo = { kind: "revoke", factAt, operationId: crypto.randomUUID(), revokesId: correctionId };
  expect((await api.post(undo)).status).toBe(200);
  expect(api.requests.map(row => row.body)).toEqual([
    { p_kind: kind, p_fact_at: factAt, p_operation_id: operationId, p_task_id: target.taskId,
      p_task_version: target.version, p_occurrence: occurrence, p_value_at: valueAt },
    { p_kind: "revoke", p_operation_id: undo.operationId, p_fact_at: factAt, p_revokes_id: correctionId },
  ]);
});

it("他人の対象・版違い・操作 ID の衝突は詳細を漏らさず 409 を返す", async () => {
  const api = client({ code: "PT409", message: "target_changed" }, 409);
  const response = await api.post(pair);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "conflict" });
});

it("確認済みの時刻と適用中の別件指定だけを読み出す", async () => {
  const row = { id: correctionId, kind: pair.kind, fact_at: factAt, task_id: target.taskId, task_version: target.version,
    node_id: null, other_task_id: other.taskId, other_version: other.version, other_node_id: null,
    priority: "owner", prevent_merge: true, occurrence: null, value_at: null };
  const api = client({ startAt: valueAt, dueAt: null, corrections: [{ ...row, user_id: crypto.randomUUID() }] });
  expect(await (await api.get()).json()).toEqual({ startAt: valueAt, dueAt: null, corrections: [row] });
  expect(api.requests).toEqual([{ path: "/rest/v1/rpc/fm_task_correction_state",
    body: { p_task_id: target.taskId, p_occurrence: occurrence } }]);
  expect((await client(null).get()).status).toBe(404);
});

it.each([
  { ...pair, userId: crypto.randomUUID() }, { ...pair, priority: "owner" }, { ...pair, other: target },
  { ...pair, target: { ...target, nodeId: crypto.randomUUID() } }, { ...pair, other: { taskId: other.taskId } },
  { ...pair, kind: "merge" }, { ...pair, operationId: "invalid" }, { ...pair, factAt: "2026-02-30" },
  { ...schedule, occurrence: undefined }, { ...schedule, occurrence: "series" }, { ...schedule, valueAt: null },
  { ...schedule, target: { ...target, nodeId: crypto.randomUUID() } }, { ...pair, kind: "revoke", revokesId: correctionId },
])("不正な範囲や本人以外の入力を保存しない %#", async body => {
  const api = client(correctionId);
  expect((await api.post(body)).status).toBe(400);
  expect((await api.get("taskId=" + target.taskId)).status).toBe(400);
  expect(api.requests).toEqual([]);
});
