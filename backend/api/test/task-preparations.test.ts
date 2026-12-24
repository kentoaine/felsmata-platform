import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeNode } from "./fake-task-tree";
import { fakeDb, request } from "./group-request";
import { oldTask } from "./old-build-models";
import { taskRow } from "./task-tree-api";

afterEach(() => { vi.unstubAllGlobals(); });

const links = ["https://lab.example.invalid/a"];
const shown = z.object({
  preparation: z.unknown().optional(),
  fm_task_nodes: z.object({
    title: z.string(), done_at: z.string().nullable(), prep_requested: z.boolean().optional(), preparation: z.unknown().optional(),
  }).array(),
});

async function read(preparations: (ids: Record<"outline" | "body", string>) => object[], requested = false) {
  const task = taskRow();
  const outline = fakeNode(task, "構成を決める", requested ? { prep_requested: true, ai_assist: "prep" } : {});
  const body = fakeNode(task, "本文を書く");
  const db = fakeDb([{ ...task, fm_task_preparations: preparations({ outline: outline.id, body: body.id }) }]);
  const response = await request("GET", `/v1/tasks/${task.id}`);
  expect(response.status).toBe(200);
  const json: unknown = await response.json();
  expect(oldTask.safeParse(json).success).toBe(true);
  expect(JSON.stringify(json)).not.toContain("fm_task_preparations");
  return { task: shown.parse(json), select: db.mock.calls[0]?.[0].searchParams.get("select") };
}

it("本人が頼んだ行動にだけ依頼の印を返し、資料が届いても本人の完了にはしない", async () => {
  const waiting = await read(() => [{ node_id: null, summary: "全体", links: [] }], true);
  expect(waiting.select).toContain("prep_requested");
  expect(waiting.task.fm_task_nodes[0]).toEqual({ title: "構成を決める", done_at: null, prep_requested: true });
  expect(waiting.task.fm_task_nodes[1]?.prep_requested).not.toBe(true);
  const arrived = await read(({ outline }) => [{ node_id: outline, summary: "案", links }], true);
  expect(arrived.task.fm_task_nodes[0]).toMatchObject({ prep_requested: true, preparation: { summary: "案", links }, done_at: null });
});

it("下準備を、付けた行動とタスク全体に分けて返し、完了は変えない", async () => {
  const { task, select } = await read(({ outline }) => [
    { node_id: null, summary: "全体の要点", links: [] }, { node_id: outline, summary: "先行研究は3本", links },
  ]);
  expect(select).toContain("fm_task_preparations(node_id,summary,links)");
  expect(task).toEqual({
    preparation: { summary: "全体の要点", links: [] },
    fm_task_nodes: [
      { title: "構成を決める", done_at: null, preparation: { summary: "先行研究は3本", links } },
      { title: "本文を書く", done_at: null },
    ],
  });
});

it("分解し直して行動が無くなっても、下準備はタスクに残る", async () => {
  const { task } = await read(() => [{ node_id: crypto.randomUUID(), summary: "前の行動の要点", links }]);
  expect(task.preparation).toEqual({ summary: "前の行動の要点", links });
  expect(task.fm_task_nodes.every(node => node.preparation === undefined)).toBe(true);
});

it("下準備が無いタスクには項目を足さない", async () => {
  expect((await read(() => [])).task).not.toHaveProperty("preparation");
});
