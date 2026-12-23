import { estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionWorks, loadEffortRatios } from "../src/action-works";
import type { NodeRow, PlanningTask, TaskWithTree } from "../src/models";
import { Db } from "../src/db";
import { fakeNode, project } from "./fake-task-tree";
import { action, goal, now, setup, simple, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const none: ReadonlyMap<string, number> = new Map();
const phaseMinutes = (kind: "report" | "slides", key: string, quantity: number | null = null) =>
  estimateTask(taskKindSpec(kind), quantity, []).phases.find(phase => phase.key === key)?.minutes ?? 0;
const sized = (nodes: readonly NodeRow[]) => nodes.filter(node => node.is_action)
  .map(({ title, minutes, minutes_source }) => ({ title, minutes, minutes_source }));
const total = (nodes: readonly NodeRow[]) => nodes.reduce((sum, node) => sum + (node.minutes ?? 0), 0);

async function decompose(answer: object, fields: object = {}, rows: TaskWithTree[] = [], options: Parameters<typeof setup>[0] = {}) {
  const state = setup({ rows, answer, ...options });
  const response = rows[0]
    ? await state.post(`/tasks/${rows[0].id}/decompose`, { force: true })
    : await state.post("/tasks", { title: "人間工学レポート", ...fields });
  return { state, task: await response.json<TaskWithTree>() };
}

describe("分解で行動ごとに大きさを付ける", () => {
  it("題名の違う行動に、それぞれの分数・負荷・分割・下準備・場所を保存して返す", async () => {
    const { task } = await decompose({ ...simple, nodes: [
      goal("g", "本文"),
      action("a", "設問を確かめる", null, { minutes: 5, cognitive: 1, physical: 1, emotional: 1 }),
      action("b", "本文の前半を書く", "g", {
        minutes: 60, cognitive: 3, physical: 1, emotional: 3, splittable: true, aiAssist: "prep", place: "work",
      }),
    ] });
    expect(task.fm_task_nodes.find(n => n.title === "設問を確かめる")).toMatchObject({
      minutes: 5, minutes_source: "llm", demand_cognitive: 1, demand_physical: 1, demand_emotional: 1,
      splittable: false, ai_assist: "none", place: null,
    });
    expect(task.fm_task_nodes.find(n => n.title === "本文の前半を書く")).toMatchObject({
      minutes: 60, minutes_source: "llm", demand_cognitive: 3, demand_physical: 1, demand_emotional: 3,
      splittable: true, ai_assist: "prep", place: "work",
    });
    expect(task.fm_task_nodes.find(n => n.title === "本文")).toMatchObject({ minutes: null, demand_cognitive: null, place: null });
    expect(task.fm_task_steps.every(step => step.minutes === 25)).toBe(true);
  });

  it("範囲外の値は端に寄せ、使えない分数とゴールの大きさは捨て、分解は成功させる", async () => {
    const { task } = await decompose({ ...simple, nodes: [
      { ...goal("g", "本文"), work: action("x", "x", null, { minutes: 90 }).work },
      action("a", "返信を書く", "g", { minutes: 2, cognitive: 0, physical: -4, emotional: 9 }),
      action("b", "全部書く", "g", { minutes: 600, cognitive: 2.4, physical: 5, emotional: 1.6 }),
      action("c", "読む", null, { minutes: 0 }), action("d", "出す"),
    ] });
    expect(task.decompose_failed).toBe(false);
    expect(task.fm_task_nodes).toMatchObject([
      { title: "本文", minutes: null, minutes_source: null },
      { title: "返信を書く", minutes: 5, demand_cognitive: 1, demand_physical: 1, demand_emotional: 3 },
      { title: "全部書く", minutes: 180, demand_cognitive: 2, demand_physical: 3, demand_emotional: 2 },
      { title: "読む", minutes: null, minutes_source: null, demand_cognitive: 1 },
      { title: "出す", minutes: null, demand_cognitive: null },
    ]);
  });

  const report = (minutes: [number, number]) => ({ ...simple, kind: "report", nodes: [
    goal("g", "下書き", null, "draft"), goal("h", "本論", "g"),
    action("a", "本論を書く", "h", { minutes: minutes[0] }), action("b", "序論を書く", "g", { minutes: minutes[1] }),
    action("c", "先生に送る", null, { minutes: 10 }),
  ] });

  it("工程の合計が工程表から3割を超えて外れたら比を保って合わせ、工程の外の行動は変えない", async () => {
    const { task } = await decompose(report([20, 10]), { kind: "report" });
    expect(phaseMinutes("report", "draft")).toBe(90);
    expect(sized(task.fm_task_nodes)).toEqual([
      { title: "本論を書く", minutes: 60, minutes_source: "table" },
      { title: "序論を書く", minutes: 30, minutes_source: "table" },
      { title: "先生に送る", minutes: 10, minutes_source: "llm" },
    ]);
  });

  it("3割以内なら AI の見積もりをそのまま使う", async () => {
    const { task } = await decompose(report([60, 40]), { kind: "report" });
    expect(sized(task.fm_task_nodes)).toContainEqual({ title: "本論を書く", minutes: 60, minutes_source: "llm" });
  });

  it.each([
    { fields: { quantity: 8000 }, amount: 8000 },
    { fields: { title: "人間工学レポート 8,000字" }, amount: 8000 },
    { fields: { goal: "４０００文字で書いて出す" }, amount: 4000 },
    { fields: { title: "第5000字と第 6000字、4000字目を直す" }, amount: null },
  ])("工程の分数は、指定された量か題名・基準に書かれた量で数え、量としては保存しない $fields", async ({ fields, amount }) => {
    const { task } = await decompose(report([10, 5]), { kind: "report", ...fields });
    const expected = phaseMinutes("report", "draft", amount);
    const draft = task.fm_task_nodes.filter(n => n.title.endsWith("論を書く"));
    expect(total(draft)).toBe(Math.min(180, Math.round(expected * 2 / 3)) + Math.round(expected / 3));
    expect(task.quantity).toBe("quantity" in fields ? fields.quantity : null);
  });

  it("通話で本人が決めた工程の倍率は反映し、過去の実績倍率は掛けない", async () => {
    const weight = { kind: "report", phase_key: "draft", multiplier: 0.5, skip: false, source: "call", updated_at: now };
    const actuals = { ...weight, phase_key: "@actuals", multiplier: 2, source: "actuals" };
    const { task } = await decompose(report([200, 100]), { kind: "report" }, [], { weights: [weight, actuals] });
    expect(total(task.fm_task_nodes.filter(n => n.title.endsWith("論を書く")))).toBe(45);
  });

  it("作り直しでは、終えた行動も含めた全部へ一度だけ配り、終えた分を残りへ足さない", async () => {
    const row = taskRow({ kind: "report", title: "人間工学レポート" });
    const draft = fakeNode(row, "下書き", { is_action: false, done_criteria: "書いた", phase_key: "draft" });
    const done = fakeNode(row, "本論を書く", {
      parent_id: draft.id, done_at: now, minutes: 40, minutes_source: "llm", demand_cognitive: 3,
    });
    fakeNode(row, "残りを書く", { parent_id: draft.id });
    project(row);
    const { task } = await decompose({ ...simple, kind: "report", nodes: [
      action("a", "序論を書く", "fixed_1", { minutes: 80 }), action("b", "結論を書く", "fixed_1", { minutes: 60 }),
    ] }, {}, [row]);
    expect(sized(task.fm_task_nodes)).toEqual([
      { title: "本論を書く", minutes: 40, minutes_source: "llm" },
      { title: "序論を書く", minutes: 40, minutes_source: "table" },
      { title: "結論を書く", minutes: 30, minutes_source: "table" },
    ]);
    expect(task.fm_task_nodes.find(n => n.id === done.id)).toMatchObject({ demand_cognitive: 3 });
  });

  it("本人の改名・並べ替えで大きさを失わない", async () => {
    const { state, task } = await decompose(report([60, 40]), { kind: "report" });
    const target = task.fm_task_nodes.find(n => n.title === "先生に送る");
    const edited = await (await state.patch(`/nodes/${target?.id ?? ""}`, { title: "先生に出す", position: 0 })).json<TaskWithTree>();
    expect(edited.fm_task_nodes.find(n => n.id === target?.id)).toMatchObject({ origin: "user", minutes: 10, minutes_source: "llm" });
  });

  it("分数は題名と基準ではなく見積もりの欄に書かせ、体調からは推測させない", async () => {
    const { state } = await decompose(simple);
    const { system } = state.modelInput();
    expect(system).toMatch(/work\.minutes.*中央値/u);
    expect(system).toMatch(/title.*所要時間の見積もり.*書かず/u);
    expect(system).toMatch(/本人の体調や能力は推測しません/u);
  });
});

describe("計画に渡す行動の大きさ", () => {
  function planning(overrides: Partial<TaskWithTree> = {}, build: (row: TaskWithTree) => void = () => undefined): PlanningTask {
    const row = taskRow(overrides);
    build(row);
    project(row);
    return row;
  }

  it("保存した大きさを木の順番で返し、終えた行動とゴールは含めない", () => {
    const task = planning({}, row => {
      const parent = fakeNode(row, "本文", { is_action: false, done_criteria: "書いた" });
      fakeNode(row, "出す", { minutes: 5, minutes_source: "llm", demand_cognitive: 1, demand_physical: 1, demand_emotional: 1,
        splittable: false, ai_assist: "none" });
      fakeNode(row, "調べる", { parent_id: parent.id, done_at: now, minutes: 30, minutes_source: "llm" });
      fakeNode(row, "書く", { parent_id: parent.id, minutes: 60, minutes_source: "table", demand_cognitive: 3, demand_physical: 1,
        demand_emotional: 3, splittable: true, ai_assist: "prep", place: "work" });
    });
    const [write, send] = [task.fm_task_nodes?.[3]?.id, task.fm_task_nodes?.[1]?.id];
    expect(actionWorks(task, none)).toEqual([
      { id: write, taskId: task.id, title: "書く", order: 0, minutes: 60, minutesSource: "table",
        demand: { cognitive: 3, physical: 1, emotional: 3 }, splittable: true, aiAssist: "prep", place: "work" },
      { id: send, taskId: task.id, title: "出す", order: 1, minutes: 5, minutesSource: "llm",
        demand: { cognitive: 1, physical: 1, emotional: 1 }, splittable: false, aiAssist: "none", place: null },
    ]);
  });

  it("大きさの無い旧データは、工程の分数を終えた行動も含めて分け、工程の負荷を使う", () => {
    const task = planning({ kind: "report" }, row => {
      const draft = fakeNode(row, "下書き", { is_action: false, done_criteria: "書いた", phase_key: "draft" });
      const polish = fakeNode(row, "見直し", { is_action: false, done_criteria: "整えた", phase_key: "polish" });
      fakeNode(row, "本論", { parent_id: draft.id, done_at: now });
      fakeNode(row, "序論", { parent_id: draft.id });
      fakeNode(row, "結論", { parent_id: draft.id });
      fakeNode(row, "書式", { parent_id: polish.id });
      fakeNode(row, "先生に送る");
    });
    const works = actionWorks(task, none);
    expect(works.map(({ title, minutes, minutesSource }) => [title, minutes, minutesSource])).toEqual([
      ["序論", 30, "table"], ["結論", 30, "table"], ["書式", phaseMinutes("report", "polish"), "table"], ["先生に送る", 25, "default"],
    ]);
    expect(works.map(({ demand }) => Math.max(demand.cognitive, demand.physical))).toEqual([3, 3, 1, 2]);
  });

  it("工程が分からなければタスクの負荷を使い、題名だけの仮の行動も1個として返す", () => {
    const task = { ...taskRow({ title: "期末レポート", load: "heavy", kind: "report" }), fm_task_nodes: undefined };
    expect(actionWorks(task, none)).toMatchObject([{
      id: task.id, taskId: task.id, title: "期末レポート", order: 0, minutes: 25, minutesSource: "default",
      demand: { cognitive: 3 }, splittable: true, aiAssist: "none", place: null,
    }]);
    const saved = planning({}, row => { fakeNode(row, row.title); });
    expect(actionWorks(saved, none)).toMatchObject([{ minutes: 25, minutesSource: "default", demand: { cognitive: 2, physical: 2, emotional: 2 } }]);
    expect(actionWorks(planning(), none)).toEqual([]);
  });

  it("種類の外にある工程の量や知らない種類でも止まらない", () => {
    const build = (row: TaskWithTree) => {
      const parent = fakeNode(row, "構成", { is_action: false, done_criteria: "決めた", phase_key: "outline" });
      fakeNode(row, "見出し", { parent_id: parent.id });
    };
    expect(actionWorks(planning({ kind: "slides", quantity: 5000 }, build), none)).toMatchObject([
      { minutes: phaseMinutes("slides", "outline"), minutesSource: "table" },
    ]);
    expect(actionWorks(planning({ kind: "retired_kind" }, build), none)).toMatchObject([{ minutes: 25, minutesSource: "default" }]);
  });

  it("120分と見積もった分割なしの実働180分を補正に使い、次の80分を90分にする", async () => {
    const db = new Db("https://example.invalid", "", "", url => {
      expect(new URL(url).pathname).toBe("/rest/v1/rpc/fm_action_actuals");
      return Promise.resolve(Response.json([{ task_kind: "report", estimated_minutes: 120, actual_seconds: 10800 }]));
    });
    const ratios = await loadEffortRatios(db);
    expect(ratios.get("report")).toBe(1.125);
    const next = planning({ kind: "report" }, task => {
      fakeNode(task, "清書", { minutes: 80, minutes_source: "table", splittable: false });
    });
    expect(actionWorks(next, ratios)).toMatchObject([{ minutes: 90, splittable: false }]);
  });

  it("種類ごとの補正を1回だけ掛け、本人が指定した分数と種類の無いタスクには掛けない", () => {
    const build = (row: TaskWithTree) => {
      fakeNode(row, "書く", { minutes: 60, minutes_source: "llm" });
      fakeNode(row, "練習", { minutes: 60, minutes_source: "stated" });
      fakeNode(row, "通し", { minutes: 160, minutes_source: "table" });
      fakeNode(row, "未定");
    };
    const ratios = new Map([["report", 1.25], ["slides", 0.5]]);
    const minutes = (kind: string | null) => actionWorks(planning({ kind }, build), ratios).map(work => work.minutes);
    expect(minutes("report")).toEqual([75, 60, 180, 31]);
    expect(minutes("slides")).toEqual([30, 60, 80, 13]);
    expect(minutes("exam")).toEqual([60, 60, 160, 25]);
    expect(minutes(null)).toEqual([60, 60, 160, 25]);
  });
});

describe("実績の読み込み", () => {
  it("1件目の実績から種類の補正が少し動く", async () => {
    const fetcher = vi.fn((url: string) => {
      expect(new URL(url).pathname).toBe("/rest/v1/rpc/fm_action_actuals");
      return Promise.resolve(Response.json([{ task_kind: "report", estimated_minutes: 20, actual_seconds: 1500 }]));
    });
    const ratios = await loadEffortRatios(new Db("https://example.invalid", "", "", fetcher));
    expect([...ratios]).toEqual([["report", 1.0625]]);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
