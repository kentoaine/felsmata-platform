import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeNode, project } from "./fake-task-tree";
import { fakeDb, request } from "../groups/group-request";
import { oldTask } from "../old-build-models";
import { now, setup, taskRow } from "./task-tree-api";

afterEach(() => { vi.unstubAllGlobals(); });

const links = ["https://lab.example.invalid/a"];
const shown = z.object({
  preparation: z.unknown().optional(),
  fm_task_nodes: z.object({
    title: z.string(), done_at: z.string().nullable(), prep_requested: z.boolean().optional(), preparation: z.unknown().optional(),
    prep_status: z.enum(["requested", "received", "returned"]).optional(),
  }).array(),
});

async function read(preparations: (ids: Record<"outline" | "body", string>) => object[], requested = false, received = false) {
  const task = taskRow();
  const outline = fakeNode(task, "構成を決める", requested ? { prep_requested: true, ai_assist: "prep" } : {});
  const body = fakeNode(task, "本文を書く");
  const db = fakeDb([{
    ...task, fm_task_preparations: preparations({ outline: outline.id, body: body.id }),
    fm_preparation_receipts: received ? [{ node_id: outline.id, received_at: now }, { node_id: body.id }] : [],
  }]);
  const response = await request("GET", `/v1/tasks/${task.id}`);
  expect(response.status).toBe(200);
  const json: unknown = await response.json();
  expect(oldTask.safeParse(json).success).toBe(true);
  expect(JSON.stringify(json)).not.toMatch(/fm_task_preparations|fm_preparation_receipts|received_at/u);
  return { task: shown.parse(json), select: db.mock.calls[0]?.[0].searchParams.get("select") };
}

it("本人が頼んだ行動にだけ依頼の印を返し、資料が届いても本人の完了にはしない", async () => {
  const waiting = await read(() => [{ node_id: null, summary: "全体", links: [] }], true);
  expect(waiting.select).toContain("prep_requested");
  expect(waiting.select).toContain("fm_preparation_receipts(node_id)");
  expect(waiting.select).not.toContain("received_at");
  expect(waiting.task.fm_task_nodes[0]).toEqual({ title: "構成を決める", done_at: null, prep_requested: true, prep_status: "requested" });
  expect(waiting.task.fm_task_nodes[1]?.prep_requested).not.toBe(true);
  const received = await read(() => [], true, true);
  expect(received.task.fm_task_nodes[0]).toMatchObject({ prep_status: "received", done_at: null });
  expect(received.task.fm_task_nodes[1]).not.toHaveProperty("prep_status");
  const arrived = await read(({ outline }) => [{ node_id: outline, summary: "案", links }], true, true);
  expect(arrived.task.fm_task_nodes[0]).toMatchObject({ prep_requested: true, prep_status: "returned", preparation: { summary: "案", links }, done_at: null });
});

it("受け取り記録の導入前に届いた下準備も戻った状態になる", async () => {
  const { task } = await read(({ outline }) => [{ node_id: outline, summary: "資料", links }], true);
  expect(task.fm_task_nodes[0]?.prep_status).toBe("returned");
});

it("完了した行動はAIに依頼できないため待ち状態を外し、受領済みの結果だけを表示する", async () => {
  const task = taskRow();
  const finished = { prep_requested: true, done_at: now };
  fakeNode(task, "目次を整理する", finished);
  const read = fakeNode(task, "図を描く", finished);
  const delivered = fakeNode(task, "出典を確認する", finished);
  fakeDb([{
    ...task, fm_preparation_receipts: [{ node_id: read.id }, { node_id: delivered.id }],
    fm_task_preparations: [{ node_id: delivered.id, summary: "資料", links }],
  }]);
  const result = shown.parse(await (await request("GET", `/v1/tasks/${task.id}`)).json());
  expect(result.fm_task_nodes.map(node => node.prep_status)).toEqual([undefined, undefined, "returned"]);
});

it("下準備を、付けた行動とタスク全体に分けて返し、完了は変えない", async () => {
  const { task, select } = await read(({ outline }) => [
    { node_id: null, summary: "全体の要点", links: [] }, { node_id: outline, summary: "先行研究は3本", links },
  ]);
  expect(select).toContain("fm_task_preparations(node_id,summary,links,session)");
  expect(task).toEqual({
    preparation: { summary: "全体の要点", links: [] },
    fm_task_nodes: [
      { title: "構成を決める", done_at: null, preparation: { summary: "先行研究は3本", links } },
      { title: "本文を書く", done_at: null },
    ],
  });
});

it("タスク全体と行動ごとの再開先を旧版でも読める形で返す", async () => {
  const overall = { title: "構成案", url: "https://lab.example.invalid/work" };
  const part = { title: "出典の一覧", url: "codex://threads/sample-id", command: "codex resume sample-id" };
  const { task } = await read(({ outline, body }) => [
    { node_id: null, summary: "全体", links: [], session: overall },
    { node_id: outline, summary: "要点", links, session: part },
    { node_id: body, summary: "本文", links: [], session: null },
  ]);
  expect(task.preparation).toEqual({ summary: "全体", links: [], session: overall });
  expect(task.fm_task_nodes[0]?.preparation).toEqual({ summary: "要点", links, session: part });
  expect(task.fm_task_nodes[1]?.preparation).toEqual({ summary: "本文", links: [] });
});

it("不正な再開先があっても要点と資料は読める", async () => {
  const { task } = await read(() => [{ node_id: null, summary: "要点", links, session: { title: "資料", command: "echo abc" } }]);
  expect(task.preparation).toEqual({ summary: "要点", links });
});

it("分解し直して行動が無くなっても、下準備はタスクに残る", async () => {
  const { task } = await read(() => [{ node_id: crypto.randomUUID(), summary: "前の行動の要点", links }]);
  expect(task.preparation).toEqual({ summary: "前の行動の要点", links });
  expect(task.fm_task_nodes.every(node => node.preparation === undefined)).toBe(true);
});

it("下準備が無いタスクには項目を足さない", async () => {
  expect((await read(() => [])).task).not.toHaveProperty("preparation");
});

it.each([true, false])("本人の一歩だけに下準備の依頼を記録し、旧版でも読めるタスクを返す %s", async prepRequested => {
  const row = taskRow({ planned_at: now });
  const action = fakeNode(row, "資料を整理する", {
    origin: "user", minutes: 80, minutes_source: "stated", progress_percent: 25, prep_requested: !prepRequested,
    ai_assist: prepRequested ? null : "prep",
  });
  project(row);
  const saved = { ...row, fm_task_nodes: [{ ...action, prep_requested: prepRequested, ai_assist: prepRequested ? "prep" : null }] };
  const db = fakeDb()
    .mockReturnValueOnce(Response.json([action]))
    .mockReturnValueOnce(Response.json([row]))
    .mockReturnValueOnce(Response.json("saved"))
    .mockReturnValueOnce(Response.json([saved]));
  const response = await request("PATCH", "/v1/nodes/" + action.id, { prepRequested });
  expect(response.status).toBe(200);
  const result: unknown = await response.json();
  expect(result).toEqual(prepRequested
    ? { ...saved, fm_task_nodes: [{ ...saved.fm_task_nodes[0], prep_status: "requested" }] }
    : saved);
  expect(oldTask.parse(result)).toEqual(oldTask.parse(row));
  expect(db.mock.calls.map(([url]) => url.pathname)).toEqual([
    "/rest/v1/fm_task_nodes", "/rest/v1/fm_tasks", "/rest/v1/rpc/fm_set_preparation_request", "/rest/v1/fm_tasks",
  ]);
  expect(JSON.parse(z.string().parse(db.mock.calls[2]?.[1].body))).toEqual({
    p_task_id: row.id, p_node_id: action.id, p_expected_updated_at: row.updated_at, p_requested: prepRequested,
  });
});

it("下準備は単独の真偽値だけを受け付け、ゴールや完了済みの一歩には依頼しない", async () => {
  const row = taskRow();
  const goal = fakeNode(row, "資料", { is_action: false, done_criteria: "揃った" });
  const done = fakeNode(row, "選ぶ", { done_at: now });
  const state = setup({ rows: [row] });
  for (const other of [{ title: "変更" }, { done: false }, { progressPercent: 50 }, { position: 2 }, { ai_assist: "prep" }]) {
    expect((await state.patch("/nodes/" + done.id, { prepRequested: false, ...other })).status).toBe(400);
  }
  for (const prepRequested of ["true", 1, null]) {
    expect((await state.patch("/nodes/" + done.id, { prepRequested })).status).toBe(400);
  }
  expect(state.requested).toEqual([]);
  for (const node of [goal, done]) {
    expect((await state.patch("/nodes/" + node.id, { prepRequested: true })).status).toBe(422);
  }
  row.status = "inbox";
  expect((await state.patch("/nodes/" + done.id, { prepRequested: true })).status).toBe(409);
  expect(state.model).not.toHaveBeenCalled();
});

it("一歩に資料が届いた後は、再依頼や取り消しで受領済みの扱いを変えない", async () => {
  const row = taskRow();
  const node = fakeNode(row, "整理する", { prep_requested: true, ai_assist: "prep" });
  for (const prepRequested of [true, false]) {
    const db = fakeDb(new Map<string, unknown>([
      ["fm_task_nodes", [node]], ["fm_tasks", [{ ...row, fm_task_preparations: [{ node_id: node.id, summary: "資料", links }] }]],
    ]));
    const response = await request("PATCH", "/v1/nodes/" + node.id, { prepRequested });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "task_changed" });
    expect(db.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "GET"]);
  }
});

it.each([
  ["ai_consent_required", 403], ["preparation_connection_required", 403], ["task_changed", 409], ["node_not_found", 404],
] as const)("下準備の保存を拒否されたら成功にしない %s", async (error, status) => {
  const row = taskRow();
  const node = fakeNode(row, "資料を選ぶ");
  const db = fakeDb(new Map<string, unknown>([
    ["fm_task_nodes", [node]], ["fm_tasks", [row]], ["rpc/fm_set_preparation_request", error],
  ]));
  const response = await request("PATCH", "/v1/nodes/" + node.id, { prepRequested: true });
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
  expect(db).toHaveBeenCalledTimes(3);
});
