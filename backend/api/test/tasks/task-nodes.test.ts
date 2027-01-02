import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import type { TaskWithTree } from "../../src/models";
import { fakeNode, project } from "./fake-task-tree";
import { env, fakeDb, request } from "../groups/group-request";
import { action, goal, now, setup, simple, slides, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function tree() {
  const row = taskRow();
  const parent = fakeNode(row, "構成", { is_action: false, done_criteria: "順番が決まる" });
  const child = fakeNode(row, "星図の題を書く", { parent_id: parent.id });
  const last = fakeNode(row, "資料を送る");
  project(row);
  return { row, parent, child, last };
}

describe("本人のタスクの節", () => {
  it("詳細と一覧で理解を返し、依存なしと木の順を区別し、DB の列名を表に出さない", async () => {
    const { row, parent, child, last } = tree();
    row.brief = { statement: "星図を使って発表する", deliverable: "説明用の星図", assumptions: ["投影する"] };
    Object.assign(parent, { after_ids: null, skippable: false, needs: null });
    Object.assign(child, { after_ids: [], skippable: true, needs: ["星図"] });
    Object.assign(last, { after_ids: [child.id], skippable: false, needs: [] });
    const legacy = fakeNode(row, "発表の準備を確認する", { after_ids: null, skippable: false, needs: null });
    const state = setup({ rows: [row] });
    const detail = await (await state.send("/tasks/" + row.id, "GET")).json<TaskWithTree>();
    const list = await (await state.send("/tasks", "GET")).json<{ tasks: TaskWithTree[] }>();
    expect(list.tasks).toEqual([detail]);
    expect(detail.brief).toEqual(row.brief);
    expect(detail.fm_task_nodes).toMatchObject([
      { id: parent.id }, { id: child.id, after: [], skippable: true, needs: ["星図"] },
      { id: last.id, after: [child.id], skippable: false, needs: [] }, { id: legacy.id },
    ]);
    for (const index of [0, 3]) {
      for (const field of ["after", "skippable", "needs"]) expect(detail.fm_task_nodes[index]).not.toHaveProperty(field);
    }
    expect(JSON.stringify(detail)).not.toContain("after_ids");
    const columns = /fm_task_nodes\(([^)]*)\)/u.exec(state.queries[0] ?? "")?.[1]?.split(",");
    expect(columns).toEqual(expect.arrayContaining(["after_ids", "skippable", "needs"]));
  });

  it("途中の記録は本人の未完了行動だけに上書きし、完了や分解で消さない", async () => {
    const { row, parent, child } = tree();
    const state = setup({ rows: [row], answer: slides });
    const path = (id: string) => "/nodes/" + id;
    for (const progressPercent of [10, 100, -25, 50.5, null, "50"]) {
      expect((await state.patch(path(child.id), { progressPercent })).status).toBe(400);
    }
    expect((await state.patch(path(child.id), { progressPercent: 25, done: true })).status).toBe(400);
    expect((await state.patch(path(parent.id), { progressPercent: 50 })).status).toBe(422);
    for (const progressPercent of [25, 50, 50, 0, 75]) {
      const response = await state.patch(path(child.id), { progressPercent });
      expect(response.status).toBe(200);
      const saved = await response.json<TaskWithTree>();
      expect(saved.status).toBe("open");
      expect(saved.fm_task_nodes.find(node => node.id === child.id)).toMatchObject({
        origin: "user", done_at: null, progress_percent: progressPercent,
      });
    }
    expect((await state.patch(path(child.id), { done: true })).status).toBe(200);
    expect((await state.patch(path(child.id), { progressPercent: 0 })).status).toBe(422);
    expect((await state.patch(path(child.id), { done: false })).status).toBe(200);
    expect(child.progress_percent).toBe(75);
    const next = await state.post("/tasks/" + row.id + "/decompose", { force: true });
    expect(next.status).toBe(200);
    expect((await next.json<TaskWithTree>()).fm_task_nodes.find(node => node.id === child.id))
      .toMatchObject({ origin: "user", progress_percent: 75 });
  });

  it("認証されていない追加・編集・削除は DB に届かない", async () => {
    const db = fakeDb();
    const id = crypto.randomUUID();
    for (const method of ["POST", "PATCH", "DELETE"]) {
      const path = method === "POST" ? `/v1/tasks/${id}/nodes` : `/v1/nodes/${id}`;
      expect((await app.request(path, { method }, env)).status).toBe(401);
    }
    expect(db).not.toHaveBeenCalled();
  });

  it("壊れた本文の再分解を空の依頼とみなさず、DB に送る前に断る", async () => {
    const db = fakeDb();
    const path = `/v1/tasks/${crypto.randomUUID()}/decompose`;
    expect((await request("POST", path, '{"kind":')).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });

  it("工程のゴールを改名しても、同じ種類の工程を照合して新しい子をつなぐ", async () => {
    const { row, parent } = tree();
    row.kind = "slides";
    parent.phase_key = "outline";
    const state = setup({ rows: [row], answer: slides });
    expect((await state.patch(`/nodes/${parent.id}`, { title: "自分の構成" })).status).toBe(200);
    const next = await state.post(`/tasks/${row.id}/decompose`, { force: true });
    expect(await next.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: [
      { id: parent.id, title: "自分の構成", origin: "user" },
      { title: "資料を送る" }, { title: "見出しを並べる", parent_id: parent.id },
    ] });
    expect(state.modelInput().input).toMatchObject({ fixed: [{ title: "自分の構成", isAction: false }] });
  });

  it("編集したゴールに新しい子がなければ未完の子を残し、別の枝は作り直す", async () => {
    const { row, parent, child, last } = tree();
    const state = setup({ rows: [row] });
    await state.patch(`/nodes/${parent.id}`, { title: "自分の構成" });
    const next = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(await next.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: [
      parent, child, { title: "資料を送る" },
    ] });
    expect(row.fm_task_nodes.some(n => n.id === last.id)).toBe(false);
    expect(state.rpcBodies).toHaveLength(1);
  });

  it("子が既にいる確定ゴールをモデルが繰り返しても、空の新規ゴールと誤認しない", async () => {
    const { row, parent, child } = tree();
    const state = setup({ rows: [row], answer: { ...simple, nodes: [
      goal("g", "自分の構成"), action("a", "発表する"),
    ] } });
    await state.patch("/nodes/" + parent.id, { title: "自分の構成" });
    const next = await state.post("/tasks/" + row.id + "/decompose", {});
    expect(await next.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: [parent, child, { title: "発表する" }] });
    expect(state.rpcBodies).toMatchObject([{ p_nodes: { nodes: [{ key: "a" }] } }]);
  });

  it("本人の改名・追加・完了を固定し、工程のないゴールにも一時キーで子をつなぐ", async () => {
    const { row, parent, child, last } = tree();
    last.done_at = now;
    const state = setup({ rows: [row], answer: { ...simple, nodes: [
      action("first", "受付に電話する", "fixed_1"), action("second", "説明を読む", "fixed_2"),
    ] } });
    await state.patch(`/nodes/${parent.id}`, { title: "健康診断の予約" });
    await state.post(`/tasks/${row.id}/nodes`, {
      title: "申込書の準備", doneCriteria: "非送信の詳細", isAction: false, parentId: parent.id,
    });
    const extra = row.fm_task_nodes.at(-1);
    const response = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(response.status).toBe(200);
    const { system, input } = state.modelInput();
    expect(system).toMatch(/確定済み.*言い換えて重ねて作らない/u);
    expect(input).toMatchObject({ fixed: [
      { key: "fixed_1", title: "健康診断の予約", isAction: false, done: false, parentKey: null },
      { key: "fixed_2", title: "申込書の準備", isAction: false, done: false, parentKey: "fixed_1" },
      { key: "fixed_3", title: last.title, isAction: true, done: true, parentKey: null },
    ] });
    for (const omitted of [row.id, parent.id, last.id, child.title, "非送信の詳細", now]) {
      expect(JSON.stringify(input)).not.toContain(omitted);
    }
    expect(row.decompose_failed).toBe(false);
    expect(row.fm_task_nodes).toHaveLength(5);
    expect(row.fm_task_nodes.find(n => n.title === "受付に電話する")?.parent_id).toBe(parent.id);
    expect(row.fm_task_nodes.find(n => n.title === "説明を読む")?.parent_id).toBe(extra?.id);
    expect(row.fm_task_nodes.find(n => n.id === last.id)).toEqual(last);
    expect(row.fm_task_nodes.some(n => n.id === child.id)).toBe(false);
  });

  it("旧データに表示可能な題名のない確定ゴールがあっても、送らずに配下を残す", async () => {
    const { row, parent, child } = tree();
    parent.title = " \u200b ";
    parent.origin = "user";
    const nested = fakeNode(row, "非送信の子", { is_action: false, parent_id: parent.id, done_criteria: "基準" });
    child.parent_id = nested.id;
    project(row);
    const state = setup({ rows: [row] });
    const response = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(state.modelInput().input).not.toHaveProperty("fixed");
    expect(await response.json()).toMatchObject({ decompose_failed: false });
    expect(row.fm_task_nodes).toEqual(expect.arrayContaining([parent, nested, child]));
  });

  it.each(["action", "depth", "collision"])("確定済みの節を使った不正な親子関係を拒む %s", async reason => {
    const { row, parent, child } = tree();
    child.origin = "user";
    const nodes = reason === "depth" ? [
      goal("a", "節", "fixed_1"), goal("b", "章", "a"), goal("c", "項", "b"), action("d", "読む", "c"),
    ] : [reason === "collision" ? action("fixed_1", "読む") : action("a", "読む", "fixed_2")];
    const state = setup({ rows: [row], answer: { ...simple, nodes } });
    await state.post(`/tasks/${row.id}/decompose`, {});
    expect(row.decompose_failed).toBe(true);
    expect(row.fm_task_nodes).toEqual(expect.arrayContaining([parent, child]));
    expect(state.rpcBodies).toHaveLength(0);
  });

  it("本人が追加した行動だけで生成結果を満たす場合は UUID を変えず失敗にもしない", async () => {
    const row = taskRow();
    const state = setup({ rows: [row] });
    await state.post(`/tasks/${row.id}/nodes`, { title: "資料を送る", isAction: true });
    const previous = structuredClone(row.fm_task_nodes);
    const next = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(await next.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: previous });
    expect(state.rpcBodies).toHaveLength(0);
  });

  it.each(["本人の行動", "編集済みのゴールの子"])("%s だけで足りて追加がない場合も、再分解の失敗を解除する", async source => {
    const row = taskRow({ decompose_failed: true });
    if (source === "本人の行動") fakeNode(row, "資料を送る", { origin: "user" });
    else {
      const parent = fakeNode(row, "提出", { origin: "user", is_action: false, done_criteria: "提出済み" });
      fakeNode(row, "資料を送る", { parent_id: parent.id });
    }
    project(row);
    const previous = structuredClone(row.fm_task_nodes);
    const state = setup({ rows: [row], answer: { ...simple, nodes: [] } });
    const next = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(await next.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: previous });
    expect(state.rpcBodies).toHaveLength(0);
  });

  it("完了済みしか確定していないときは空の提案で成功にせず、元の未完了の行動を残す", async () => {
    const row = taskRow();
    fakeNode(row, "資料を作る", { done_at: now });
    fakeNode(row, "提出する");
    project(row);
    const previous = structuredClone(row.fm_task_nodes);
    const state = setup({ rows: [row], answer: { ...simple, nodes: [] } });
    const next = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(await next.json()).toMatchObject({ decompose_failed: true, fm_task_nodes: previous });
    expect(state.rpcBodies).toHaveLength(0);
  });

  it("追加・題名・順番・完了基準・完了を保護し、同じゴールの新しい行動だけ足す", async () => {
    const { row, parent, child, last } = tree();
    const answer = { ...simple, nodes: [
      goal("g", "構成"), action("a", "章の見出しを書く", "g"), action("b", "要点を書く", "g"),
      action("c", "資料を送る"), action("d", "会場を確認する"),
    ] };
    const state = setup({ rows: [row], answer });
    const change = await state.patch(`/nodes/${child.id}`, { title: "章の見出しを書く", position: 0 });
    expect(change.status).toBe(200);
    expect((await state.patch(`/nodes/${parent.id}`, { doneCriteria: "見出しが並んでいる" })).status).toBe(200);
    const add = await state.post(`/tasks/${row.id}/nodes`, { title: "会場を確認する", isAction: true, position: 0 });
    expect(add.status).toBe(201);
    const added = row.fm_task_nodes.find(n => n.title === "会場を確認する");
    expect(added).toMatchObject({ position: 0, origin: "user" });
    last.done_at = now;
    project(row);
    const response = await state.post(`/tasks/${row.id}/decompose`, {});
    expect(response.status).toBe(200);
    const result = await response.json<TaskWithTree>();
    expect(result.fm_task_nodes).toHaveLength(5);
    expect(result.fm_task_nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: child.id, origin: "user", title: "章の見出しを書く" }),
      expect.objectContaining({ id: parent.id, origin: "user", done_criteria: "見出しが並んでいる" }),
      expect.objectContaining({ id: last.id, origin: "ai", done_at: now }),
      expect.objectContaining({ id: added?.id, origin: "user", position: 0 }),
      expect.objectContaining({ parent_id: parent.id, origin: "ai", title: "要点を書く" }),
    ]));
    expect(state.rpcBodies).toMatchObject([{ p_expected_done_ids: [last.id], p_nodes: { nodes: [
      { key: "b", parent_key: null, parent_id: parent.id, title: "要点を書く" },
    ] } }]);
    expect(state.modelInput().input).toMatchObject({ fixed: [
      { title: parent.title }, { title: child.title }, { title: last.title, done: true }, { title: added?.title },
    ] });
  });

  it("ゴールを追加して行動をつなぎ、子を残したまま親を消せない", async () => {
    const row = taskRow();
    const state = setup({ rows: [row] });
    const path = `/tasks/${row.id}/nodes`;
    const added = await state.post(path, { title: "本文", isAction: false, doneCriteria: "本文が揃う" });
    expect(added.status).toBe(201);
    const parent = row.fm_task_nodes[0];
    if (!parent) throw new Error("missing goal");
    expect((await state.post(path, { title: "書き出しを決める", parentId: parent.id, isAction: true })).status).toBe(201);
    const child = row.fm_task_nodes[1];
    if (!child) throw new Error("missing action");
    expect(child.origin).toBe("user");
    expect((await state.send(`/nodes/${parent.id}`, "DELETE")).status).toBe(409);
    expect((await state.send(`/nodes/${child.id}`, "DELETE")).status).toBe(409);
    expect(row.fm_task_steps[0]?.id).toBe(child.id);
    expect((await state.post(path, { title: "提出する", isAction: true })).status).toBe(201);
    expect((await state.send(`/nodes/${child.id}`, "DELETE")).status).toBe(204);
    expect(row.fm_task_steps.map(step => step.title)).toEqual(["提出する"]);
    expect(state.edited.at(-1)).toMatchObject({ p_node_id: child.id, p_change: { archive: true } });
    expect((await state.send(`/nodes/${parent.id}`, "DELETE")).status).toBe(204);
    expect(row.fm_task_nodes).toMatchObject([{ title: "提出する" }]);
  });

  it("行動を完了・取り消しし、合意した開始時刻の同期と計画日の引き渡しを維持する", async () => {
    const row = taskRow({ planned_at: now });
    const child = fakeNode(row, "送る");
    project(row);
    const state = setup({ rows: [row] });
    const path = `/nodes/${child.id}`;
    const done = await state.patch(path, { done: true });
    expect(await done.json()).toMatchObject({ status: "done", fm_task_nodes: [{ origin: "ai", done_at: expect.any(String) as string }] });
    const restored = await state.patch(path, { done: false });
    expect(await restored.json()).toMatchObject({ status: "open", fm_task_nodes: [{ origin: "ai", done_at: null }] });
    expect(state.edited).toMatchObject([
      { p_change: { done_at: expect.any(String) as string, plan_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string } },
      { p_change: { done_at: null } },
    ]);
    expect(state.scheduler.agreed).toHaveLength(2);
    expect(state.requested.join(" ")).not.toMatch(/actuals|weights/u);
    expect((await state.post(`/tasks/${row.id}/decompose`, { force: true })).status).toBe(200);
    expect(row.fm_task_nodes).toMatchObject([{ title: "資料を送る", origin: "ai" }]);
    expect(row.fm_task_nodes[0]?.id).not.toBe(child.id);
  });

  it.each(["done", "inbox"] as const)("%s の追加・変更・削除は断り、取り消しとの抱き合わせも許さない", async status => {
    const { row, last } = tree();
    row.status = status;
    last.done_at = now;
    const state = setup({ rows: [row] });
    const path = `/nodes/${last.id}`;
    expect((await state.post(`/tasks/${row.id}/nodes`, { title: "追加", isAction: true })).status).toBe(409);
    for (const change of [{ title: "改名" }, { position: 1 }, { done: true }, { done: false, title: "別名" }]) {
      expect((await state.patch(path, change)).status).toBe(409);
    }
    if (status === "inbox") expect((await state.patch(path, { done: false })).status).toBe(409);
    expect((await state.send(path, "DELETE")).status).toBe(409);
    expect(state.edited).toEqual([]);
  });

  it("未完了の行動が残らない削除は断り、完了の切り替えや同じ値の再送で作り手を変えない", async () => {
    const { row, child, last } = tree();
    const state = setup({ rows: [row] });
    expect((await state.patch(`/nodes/${child.id}`, { position: 0 })).status).toBe(200);
    expect(child.origin).toBe("ai");
    expect((await state.patch(`/nodes/${last.id}`, { title: last.title, done: true })).status).toBe(200);
    expect(last.origin).toBe("ai");
    const response = await state.send(`/nodes/${child.id}`, "DELETE");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "last_action" });
    expect((await state.patch(`/nodes/${last.id}`, { position: 0 })).status).toBe(200);
    expect(last.origin).toBe("user");
    expect((await state.patch(`/nodes/${last.id}`, { done: false })).status).toBe(200);
    expect(last.origin).toBe("user");
  });

  it("別タスクや本人に見えない節は変更・削除・親指定できない", async () => {
    const { row, parent } = tree();
    const other = taskRow();
    const state = setup({ rows: [row, other] });
    const inaccessible = crypto.randomUUID();
    expect((await state.patch(`/nodes/${inaccessible}`, { title: "変更" })).status).toBe(404);
    expect((await state.send(`/nodes/${inaccessible}`, "DELETE")).status).toBe(404);
    expect((await state.post(`/tasks/${inaccessible}/nodes`, { title: "追加", isAction: true })).status).toBe(404);
    for (const parentId of [inaccessible, parent.id]) {
      expect((await state.post(`/tasks/${other.id}/nodes`, { title: "追加", isAction: true, parentId })).status).toBe(404);
    }
    expect(state.edited).toHaveLength(0);
  });

  it("行動を親にせず、完了基準をゴールに限り、重複・空欄・任意の列指定を断る", async () => {
    const { row, child, parent } = tree();
    const state = setup({ rows: [row] });
    const path = `/tasks/${row.id}/nodes`;
    expect((await state.post(path, { title: "読む", isAction: true, parentId: child.id })).status).toBe(422);
    expect((await state.post(path, { title: "読む", isAction: false })).status).toBe(400);
    expect((await state.post(path, { title: "読む", isAction: false, doneCriteria: " " })).status).toBe(400);
    expect((await state.post(path, { title: "読む", isAction: false, doneCriteria: "基".repeat(401) })).status).toBe(400);
    expect((await state.post(path, { title: "読む", isAction: true, doneCriteria: "読んだ" })).status).toBe(400);
    expect((await state.post(path, { title: " 資料を送る ", isAction: true })).status).toBe(409);
    expect((await state.patch(`/nodes/${child.id}`, { doneCriteria: "確認済み" })).status).toBe(422);
    expect((await state.patch(`/nodes/${parent.id}`, { done: true })).status).toBe(422);
    for (const change of [{}, { origin: "ai" }, { title: " " }, { position: -1 }, { minutes: 20 }, { title: "長".repeat(121) }]) {
      expect((await state.patch(`/nodes/${child.id}`, change)).status).toBe(400);
    }
    expect(state.edited).toHaveLength(0);
  });

  it("本人が書いた題名・完了基準にはモデルの見積もり・連番・医療表現・文数の検査を適用しない", async () => {
    const { row, parent, child } = tree();
    const state = setup({ rows: [row] });
    const added = { title: " 通院（1/4） ", isAction: false, doneCriteria: "薬を飲む。記録する。" };
    expect((await state.post("/tasks/" + row.id + "/nodes", added)).status).toBe(201);
    expect(row.fm_task_nodes.at(-1)).toMatchObject({ title: added.title.trim(), done_criteria: added.doneCriteria });
    expect((await state.patch("/nodes/" + parent.id, { doneCriteria: "15分で調べる" })).status).toBe(200);
    expect((await state.patch("/nodes/" + child.id, { title: "健康診断を予約する その2" })).status).toBe(200);
    expect(state.model).not.toHaveBeenCalled();
  });

  it("手で追加するときも深さと行動数を制限する", async () => {
    const { row, parent } = tree();
    const p2 = fakeNode(row, "章", { parent_id: parent.id, is_action: false, done_criteria: "章が揃う" });
    const p3 = fakeNode(row, "節", { parent_id: p2.id, is_action: false, done_criteria: "節が揃う" });
    const state = setup({ rows: [row] });
    const path = `/tasks/${row.id}/nodes`;
    expect((await state.post(path, { parentId: p3.id, title: "深すぎる", isAction: false, doneCriteria: "揃う" })).status).toBe(422);
    for (let i = 0; i < 38; i++) fakeNode(row, `設問${String(i)}を解く`);
    expect((await state.post(path, { title: "追加", isAction: true })).status).toBe(422);
    expect(state.edited).toHaveLength(0);
  });

  it("本人のトークンを経由し、他人の節に RLS が行を返さないときは編集 RPC を呼ばない", async () => {
    const db = fakeDb();
    const path = `/v1/nodes/${crypto.randomUUID()}`;
    const response = await request("PATCH", path, { done: true });
    expect(response.status).toBe(404);
    expect(db).toHaveBeenCalledOnce();
    expect(db.mock.calls[0]?.[0].searchParams.get("archived_at")).toBe("is.null");
  });
});

it("別の木を経由して循環する並べ替え・追加・再分解には 409 と理由を返す", async () => {
  const { row, last, parent } = tree();
  const state = setup({ rows: [row], failPlan: "link_cycle", answer: slides });
  for (const response of [
    await state.patch("/nodes/" + last.id, { position: 0 }),
    await state.post("/tasks/" + row.id + "/nodes", { title: "追加", isAction: true, parentId: parent.id }),
    await state.post("/tasks/" + row.id + "/decompose", { force: true }),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "link_cycle" });
  }
});
