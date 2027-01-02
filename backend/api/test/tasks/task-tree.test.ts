import { TASK_KINDS, TASK_KIND_TABLE, taskKindSpec, type TaskPhaseSpec } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskWithTree } from "../../src/models";
import { fakeNode, project } from "./fake-task-tree";
import { action, goal, modelResult, now, setup, simple, slides, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const material = { kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call", updated_at: now };
const correction = { ...material, phase_key: "@actuals", multiplier: 1.6, skip: false, source: "actuals" };
const modelPhase = ({ key, name, todo, steps }: TaskPhaseSpec) => ({ key, name, todo, steps });
const allStages = (kind: string, title: string) => {
  if (kind === "exam") return "試験勉強、持ち込み可";
  if (kind === "social_post") return "SNS投稿の確認を依頼してから予約投稿する";
  return title;
};
const actions = (count: number) => Array.from({ length: count }, (_, i) => action(`a${String(i)}`, `設問${String(i)}に答える`));
const pairs = (count: number) => Array.from({ length: count }, (_, i) => {
  const key = `g${String(i)}`;
  return [goal(key, `章${String(i)}`), action(`p${String(i)}`, "題を決める", key)];
}).flat();

describe("タスクの一括分解", () => {
  it.each(TASK_KINDS)("種類 %s の工程と行動の手本を渡し、時間と負荷を外して量は未入力のままにする", async kind => {
    const state = setup({ answer: { ...simple, kind } });
    const title = allStages(kind, "草案を出す");
    const response = await state.post("/tasks", { title, kind });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind, quantity: null, decompose_failed: false, goal: simple.goal });
    expect(state.modelInput().input).toEqual({
      title, goal: "", kind, quantity: null,
      phases: taskKindSpec(kind).phases.map(modelPhase),
    });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("持ち込み資料を省く設定なら工程と手本を渡さず、モデルが復活させても保存しない", async () => {
    const sheet = { ...material, kind: "exam", phase_key: "sheet" };
    const nodes = [goal("g", "公式集", null, "sheet"), action("a", "公式を清書する", "g")];
    const state = setup({ weights: [sheet], answer: { ...simple, kind: "exam", nodes } });
    const response = await state.post("/tasks", { title: "期末試験の準備", kind: "exam" });
    expect(state.modelInput().input).toMatchObject({
      phases: taskKindSpec("exam").phases.filter(phase => phase.key !== "sheet").map(modelPhase),
    });
    expect(await response.json()).toMatchObject({ decompose_failed: true });
    expect(state.rpcBodies).toEqual([]);
  });

  it("外部の AI への送信に未同意なら、任意の量と基準を保ち、工程の省略だけを反映し、体調・生活・記憶・時間の値は送信も保存もしない", async () => {
    const state = setup({ weights: [material, correction], answer: slides });
    const input = {
      title: "発表の資料", goal: "発表会に提出する", kind: "slides", quantity: 7, minutes: 120,
      categoryId: crypto.randomUUID(), dueAt: now, level: "low", axes: { sleep: "mid" },
      easeToday: true, condition: "非送信の目安", memories: ["非送信の文"], lifeContext: "生活の事情", sleep: "非送信の値",
    };
    const response = await state.post("/tasks", input);
    expect(response.status).toBe(201);
    const body = await response.json<TaskWithTree>();
    expect(body).toMatchObject({
      goal: input.goal, kind: input.kind, quantity: input.quantity, estimate_minutes: null, estimate_scale: null,
      fm_task_nodes: [{ title: "構成", phase_key: "outline" }, { title: "見出しを並べる" }, { title: "資料を送る" }],
    });
    expect(body.fm_task_nodes[1]?.parent_id).toBe(body.fm_task_nodes[0]?.id);
    const { input: sent, system, schema } = state.modelInput();
    expect(sent).toEqual({
      title: input.title, goal: input.goal, kind: input.kind, quantity: input.quantity,
      phases: taskKindSpec("slides").phases.filter(p => p.key !== "material").map(modelPhase),
    });
    expect(system).toMatch(/steps は各工程の行動の手本.*具体的な対象があれば.*入力に無い番号や固有名は作りません/u);
    expect(system).toMatch(/当てはまらない工程と手本は省き.*足りない作業は足し.*一つの行動にまとめ/u);
    expect(system).toMatch(/一単位を一行動にせず.*中身のまとまり.*件数の上限に収め/u);
    expect(system).toMatch(/useWhen は種類の使いどころ.*専用の種類/u);
    expect(system).toMatch(/所要時間の見積もり.*時間で切った.*連番.*分割しません/u);
    expect(system).toMatch(/今すぐ.*一つの具体的な行動/u);
    expect(system).toContain("一回の集中");
    expect(system).toContain("診断");
    expect(state.requested.filter(r => r.endsWith("fm_profiles"))).toEqual(["GET fm_profiles"]);
    expect(state.requested.join(" ")).not.toMatch(/memories|condition|actuals|categories|embeddings|task_nodes/u);
    expect(JSON.stringify([schema, state.rpcBodies, body.fm_task_nodes])).not.toMatch(
      /multiplier|duration|size|scale|load|1\/4|その 2|非送信|生活の事情|easeToday|sleep/iu,
    );
    expect(state.rpcBodies).toHaveLength(1);
    expect(state.model).toHaveBeenCalledOnce();
  });

  it.each([{}, { kind: "auto" }, { quantity: 6 }, { kind: "auto", quantity: 6 }])(
    "種類未定は省略を反映した全種類から一度で分け、選んだ工程を保存する %j", async fields => {
      const state = setup({ weights: [material, correction], answer: slides });
      const result = await (await state.post("/tasks", { title: "報告書", ...fields })).json<TaskWithTree>();
      const quantity = "quantity" in fields ? fields.quantity : null;
      const templates = TASK_KIND_TABLE.map(({ kind, label, useWhen, phases }) => ({
        kind, label, useWhen, phases: phases.filter(p => kind !== "slides" || p.key !== "material").map(modelPhase),
      }));
      expect(state.modelInput().input).toEqual({ title: "報告書", goal: "", kind: null, quantity, templates });
      expect(result).toMatchObject({ kind: "slides", quantity, decompose_failed: false });
      expect(result.fm_task_nodes[0]).toMatchObject({ phase_key: "outline" });
      expect(state.requested.filter(r => r === "GET fm_task_kind_weights")).toHaveLength(1);
      expect(state.model).toHaveBeenCalledOnce();
    },
  );

  it.each(TASK_KIND_TABLE)("自動分類した $kind の工程をゴールに使う", async ({ kind, label, phases }) => {
    const nodes = phases.flatMap(({ key, name, steps }) => [goal(key, name, null, key), action("do_" + key, steps[0] ?? name, key)]);
    const state = setup({ answer: { ...simple, kind, nodes } });
    const result = await (await state.post("/tasks", { title: allStages(kind, label) })).json<TaskWithTree>();
    expect(result.kind).toBe(kind);
    expect(result.fm_task_nodes.filter(n => !n.is_action).map(n => n.phase_key)).toEqual(phases.map(p => p.key));
  });

  it.each([
    { kind: "slides", phase: "material", title: "図の用意" },
    { kind: "slides", phase: null, title: "素材を集める" },
    { kind: "slides", phase: "research", title: "文献調査" },
    { kind: null, phase: "outline", title: "章立て" },
  ])("自動分類でも選択外・省略された工程は保存しない %j", async ({ kind, phase, title }) => {
    const nodes = [goal("g", title, null, phase), action("a", "集める", "g")];
    const state = setup({ weights: [material], answer: { ...simple, kind, nodes } });
    const result = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
    expect(result.decompose_failed).toBe(true);
    expect(state.rpcBodies).toEqual([]);
  });

  it("種類を変えたときだけ別単位の量を引き継がず、本人の指定を優先する", async () => {
    const row = taskRow({ kind: "report", quantity: 2000 });
    const state = setup({ rows: [row], answer: slides });
    const path = `/tasks/${row.id}/decompose`;
    expect(await (await state.post(path, { kind: "slides" })).json()).toMatchObject({ kind: "slides", quantity: null });
    expect(await (await state.post(path, { quantity: 12 })).json()).toMatchObject({ kind: "slides", quantity: 12 });
    expect((await state.post(path, { quantity: 101 })).status).toBe(422);
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(row.quantity).toBe(12);
  });

  it.each([{ kind: "slides", quantity: 101 }, { kind: "auto", quantity: 20001 }, { quantity: 1_000_001 }])(
    "量が範囲外なら登録前に断る %j", async fields => {
      const state = setup();
      const response = await state.post("/tasks", { title: "報告書", ...fields });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "quantity_out_of_range" });
      expect(state.rows).toHaveLength(0);
      expect(state.model).not.toHaveBeenCalled();
    },
  );

  it("配列で親が後ろにあっても深さ4まで保存し、兄弟は出現順に並ぶ", async () => {
    const nodes = [
      action("a", "題名を決める", "g3"), goal("g1", "全体"), action("c", "提出する"),
      goal("g3", "見出し", "g2"), goal("g2", "本文", "g1"), action("b", "小見出しを書く", "g3"),
    ];
    const state = setup({ answer: { ...simple, nodes } });
    const result = await (await state.post("/tasks", { title: "報告書" })).json<TaskWithTree>();
    expect(result.decompose_failed).toBe(false);
    expect(result.fm_task_steps.map(step => step.title)).toEqual(["題名を決める", "小見出しを書く", "提出する"]);
    expect(result.fm_task_nodes).toHaveLength(6);
  });

  it("60節・40行動を受け付け、別の親の下の同名の行動は残す", async () => {
    const state = setup({ answer: { ...simple, nodes: [...pairs(20), ...actions(20)] } });
    const result = await (await state.post("/tasks", { title: "報告書" })).json<TaskWithTree>();
    expect(result.fm_task_nodes).toHaveLength(60);
    expect(result.fm_task_steps).toHaveLength(40);
  });

  it("同じ親の下の表記ゆれをまとめ、重複したゴールの異なる子は失わない", async () => {
    const nodes = [
      goal("g", "章 Ａ"), goal("h", "章 A "), action("a", "題を決める", "g"), action("b", " 題を決める ", "h"),
      action("c", "要点を書く", "h"), action("d", "要点を書く"),
    ];
    const state = setup({ answer: { ...simple, nodes } });
    const result = await (await state.post("/tasks", { title: "報告書" })).json<TaskWithTree>();
    expect(result.fm_task_nodes.map(n => n.title)).toEqual(["章 Ａ", "題を決める", "要点を書く", "要点を書く"]);
    expect(result.fm_task_nodes[2]?.parent_id).toBe(result.fm_task_nodes[0]?.id);
  });
});

describe("分解しない経路と失敗時の保持", () => {
  it("最初の行動を保存できなければ新規タスクも開始の約束も作らない", async () => {
    const state = setup({ failFirstAction: true });
    const response = await state.post("/tasks", { title: "資料を確認する", plannedAt: now });
    expect(response.status).toBe(502);
    expect(state.rows).toEqual([]);
    expect(state.requested).toEqual(["POST rpc/fm_create_open_task"]);
    expect(state.model).not.toHaveBeenCalled();
    expect(state.scheduler.agreed).toHaveLength(0);
  });

  it("受け入れ時の行動保存に失敗したら元の Inbox を保持する", async () => {
    const row = taskRow({ status: "inbox", source: "watch" });
    const original = structuredClone(row);
    const state = setup({ rows: [row], failFirstAction: true });
    const response = await state.patch(`/tasks/${row.id}`, { status: "open", title: "受け入れ後の題名", plannedAt: now });
    expect(response.status).toBe(502);
    expect(state.rows).toEqual([original]);
    expect(state.scheduler.agreed).toHaveLength(0);
    expect(state.model).not.toHaveBeenCalled();
  });

  it("取り込み直後と一覧の再取得時に、同名のタスクを元の ID で区別できる", async () => {
    const state = setup();
    for (const externalId of ["google:jan", "google:feb"]) {
      const response = await state.post("/tasks", { title: "月次報告", source: "import", externalId });
      expect(await response.json()).toMatchObject({ status: "inbox", external_id: externalId });
    }
    const list = await state.send("/tasks", "GET");
    const { tasks } = await list.json<{ tasks: TaskWithTree[] }>();
    expect(tasks.map(task => task.external_id).sort()).toEqual(["google:feb", "google:jan"]);
  });

  it.each(["watch", "import", "manual"])("Inbox 登録 %s は受け入れまで分けず、受け入れの再送・完了取り消しでは作り直さない", async source => {
    const state = setup();
    const created = await (await state.post("/tasks", { title: "資料", source, status: source === "manual" ? "inbox" : "open" })).json<TaskWithTree>();
    expect(created).toMatchObject({ status: "inbox", fm_task_steps: [], fm_task_nodes: [] });
    expect(state.model).not.toHaveBeenCalled();
    const path = `/tasks/${created.id}`;
    expect((await state.post(`${path}/decompose`, {})).status).toBe(409);
    const adopted = await state.patch(path, { status: "open", title: "資料の提出" });
    expect(await adopted.json()).toMatchObject({ status: "open", decompose_failed: false, fm_task_steps: [{ minutes: 25 }] });
    expect(state.modelInput().input).toMatchObject({ title: "資料の提出" });
    await state.patch(path, { status: "open" });
    const row = state.rows[0];
    if (!row) throw new Error("missing task");
    row.status = "done";
    await state.patch(path, { status: "open" });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("0.2.0 が追加直後に送る空の分解依頼は UUID を変えず、明示した再生成は受ける", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now) + 20_000);
    const state = setup({ answer: slides });
    const task = await (await state.post("/tasks", { title: "資料", kind: "slides" })).json<TaskWithTree>();
    const retry = await state.post(`/tasks/${task.id}/decompose`, {});
    expect(await retry.json()).toEqual(task);
    expect(state.model).toHaveBeenCalledOnce();
    expect((await state.post(`/tasks/${task.id}/decompose`, { force: true })).status).toBe(200);
    expect(state.model).toHaveBeenCalledTimes(2);
  });

  it("自動分類で種類が付かなかった場合も、0.2.0 の追加直後の再送で二重に分けない", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now) + 10_000);
    const state = setup();
    const task = await (await state.post("/tasks", { title: "資料", kind: "auto" })).json<TaskWithTree>();
    expect(task.kind).toBeNull();
    expect(await (await state.post(`/tasks/${task.id}/decompose`, {})).json()).toEqual(task);
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("すべての行動が終わっているときは保持し、見えないタスクは404にする", async () => {
    const row = taskRow();
    fakeNode(row, "提出する", { done_at: now });
    project(row);
    const state = setup({ rows: [row] });
    expect(await (await state.post(`/tasks/${row.id}/decompose`, {})).json()).toEqual(row);
    expect((await state.post(`/tasks/${crypto.randomUUID()}/decompose`, {})).status).toBe(404);
    expect(state.model).not.toHaveBeenCalled();
    expect(state.rpcBodies).toHaveLength(0);
  });

  it.each([
    ["親の不在", [action("a", "読む", "missing")]],
    ["自己参照", [goal("g", "骨子", "g"), action("a", "読む", "g")]],
    ["閉路", [goal("g", "骨子", "h"), goal("h", "本文", "g"), action("a", "読む", "h")]],
    ["深さ5", [goal("g", "骨子"), goal("h", "本文", "g"), goal("i", "章", "h"), goal("j", "節", "i"), action("a", "読む", "j")]],
    ["41行動", actions(41)], ["61節", [...pairs(21), ...actions(19)]],
    ["空配列", []], ["ゴールが葉", [goal("g", "骨子"), action("a", "読む")]],
    ["行動に子", [action("a", "読む"), action("b", "書く", "a")]],
    ["キー重複", [action("a", "読む"), action("a", "書く")]],
    ["基準が空", [{ ...goal("g", "骨子"), doneCriteria: " " }, action("a", "読む", "g")]],
    ["基準が二文", [{ ...goal("g", "骨子"), doneCriteria: "要点が揃う。順序が決まる。" }, action("a", "読む", "g")]],
    ["基準なし", [{ ...goal("g", "骨子"), doneCriteria: null }, action("a", "読む", "g")]],
    ["行動に基準", [{ ...action("a", "読む"), doneCriteria: "読んだ" }]],
    ["表にない工程", [goal("g", "骨子", null, "missing"), action("a", "読む", "g")]],
    ["省略した工程", [goal("g", "素材", null, "material"), action("a", "読む", "g")]],
    ["省略した工程の題名", [goal("g", "素材を集める"), action("a", "読む", "g")]],
    ["行動に分数", [{ ...action("a", "読む"), minutes: 25 }]],
    ["大きさ", [{ ...action("a", "読む"), size: "short" }]],
    ["題名の大きさ", [action("a", "読む（サイズ：小）")]], ["不可視の題名", [action("a", "\u200b")]],
    ["輪切り", [action("a", "資料（１／４）")]], ["通し番号", [action("a", "資料（その 2）")]],
    ["所要時間", [action("a", "本文を２５分読む")]], ["時間", [action("a", "一時間練習する")]],
    ["英語の所要時間", [action("a", "Read for 25 minutes before writing")]],
    ["体調", [action("a", "寝不足なので控える")]], ["断定", [action("a", "これで治る")]],
  ] as const)("%s は保存せず、タスクと互換の一歩を残す", async (_, nodes) => {
    const state = setup({ weights: [material], answer: { ...slides, nodes } });
    const response = await state.post("/tasks", { title: "資料", kind: "slides", minutes: 90 });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      decompose_failed: true, fm_task_nodes: [{ title: "資料", is_action: true }], fm_task_steps: [{ title: "資料", minutes: 25 }],
    });
    expect(state.rpcBodies).toHaveLength(0);
  });

  it.each([
    { title: "睡眠不足なので早く帰る" }, { goal: "体調をもとに判断する" }, { goal: "コンディションの値を使う" },
    { title: "心\u200b拍を測る" }, { goal: "blood pressure" }, { goal: "condition_score" },
  ])(
    "タスクの題名と基準は記憶の検査にかけず、本人が入力した項目だけを分解に使う %j", async fields => {
      const log = vi.spyOn(console, "error");
      const state = setup();
      const result = await (await state.post("/tasks", { title: "資料", ...fields })).json<TaskWithTree>();
      expect(result.decompose_failed).toBe(false);
      expect(state.modelInput().input).toMatchObject(fields);
      expect(log).not.toHaveBeenCalled();
    },
  );

  it.each(["timeout", "refusal", "truncated", "server"] as const)("モデルの %s は壊れた出力だけ再試行し、直らなければ元の木と失敗の印を返す", async reason => {
    const task = taskRow();
    fakeNode(task, "先に決めた行動");
    project(task);
    const before = structuredClone(task.fm_task_nodes);
    const state = setup({ rows: [task] });
    if (reason === "timeout") {
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("timeout", "TimeoutError")));
    } else if (reason === "server") state.model.mockResolvedValueOnce(new Response(null, { status: 503 }));
    else {
      const message = reason === "refusal" ? { content: null, refusal: "非公開の理由" } : { content: '{"nodes":' };
      state.model.mockImplementation(() => Promise.resolve(Response.json({ choices: [{ message }] })));
    }
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await state.post(`/tasks/${task.id}/decompose`);
    expect(await response.json()).toMatchObject({ decompose_failed: true, fm_task_nodes: before });
    expect(state.rpcBodies).toHaveLength(0);
    expect(state.model).toHaveBeenCalledTimes(reason === "truncated" ? 2 : 1);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/非公開|先に決めた行動|発表の資料/u);
  });

  it.each(["database", "network"] as const)("保存の失敗 %s は追加のタスクを利用可能な状態に保つ", async failPlan => {
    const state = setup({ answer: slides, failPlan });
    const response = await state.post("/tasks", { title: "資料", kind: "slides", quantity: 8 });
    expect(await response.json()).toMatchObject({ decompose_failed: true, kind: "slides", quantity: 8, fm_task_steps: [{ minutes: 25 }] });
    expect(state.rows).toHaveLength(1);
  });

  it("保存済みの木を読み直せなくても、仮の一歩や失敗の印を戻さない", async () => {
    const state = setup({ failPlan: "read" });
    const response = await state.post("/tasks", { title: "資料" });
    expect(response.status).toBe(502);
    expect(state.rows[0]).toMatchObject({ decompose_failed: false, fm_task_steps: [{ title: "資料を送る" }] });
  });
});

describe("再分解の競合", () => {
  function holdNextResponse(state: ReturnType<typeof setup>) {
    let release: (response: Response) => void = () => { throw new Error("missing request"); };
    state.model.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    return (value: object) => { release(modelResult(value)); };
  }

  it("生成の途中で本人が改名したら、古い要求では木も親の種類も変更しない", async () => {
    const row = taskRow();
    const child = fakeNode(row, "調べる");
    project(row);
    const state = setup({ rows: [row], answer: slides });
    const release = holdNextResponse(state);
    const generating = state.post(`/tasks/${row.id}/decompose`, { kind: "slides" });
    await vi.waitFor(() => { expect(state.model).toHaveBeenCalledOnce(); });
    expect((await state.patch(`/nodes/${child.id}`, { title: "資料を確認する" })).status).toBe(200);
    release(slides);
    const response = await generating;
    expect(response.status).toBe(409);
    expect(row).toMatchObject({
      kind: null, decompose_failed: false, fm_task_nodes: [{ id: child.id, title: "資料を確認する", origin: "user" }],
    });
  });

  it.each([
    { label: "40行動", nodes: actions(40) },
    { label: "60節", nodes: pairs(30) },
  ])("保存する上限 $label には本人が追加した節も含める", async ({ nodes }) => {
    const task = taskRow();
    const item = fakeNode(task, "決めた行動", { origin: "user" });
    project(task);
    const state = setup({ rows: [task], answer: { ...simple, nodes } });
    const next = await state.post(`/tasks/${task.id}/decompose`);
    expect(await next.json()).toMatchObject({ decompose_failed: true, fm_task_nodes: [item] });
    expect(state.rpcBodies).toHaveLength(0);
  });

  it("Inbox の受け入れを分解中に再送しても、版を進めず1回だけ木を作る", async () => {
    const row = taskRow({ source: "watch", status: "inbox" });
    const state = setup({ rows: [row] });
    const path = `/tasks/${row.id}`;
    const release = holdNextResponse(state);
    const first = state.patch(path, { status: "open" });
    await vi.waitFor(() => { expect(state.model).toHaveBeenCalledOnce(); });
    const version = row.updated_at;
    expect((await state.patch(path, { status: "open" })).status).toBe(200);
    expect(row.updated_at).toBe(version);
    release(simple);
    expect(await (await first).json()).toMatchObject({ decompose_failed: false, fm_task_steps: [{ title: "資料を送る" }] });
    expect(state.model).toHaveBeenCalledOnce();
    expect(state.rpcBodies).toHaveLength(1);
  });

  it("同じ版の要求は先に保存した1件だけを採用し、後続には409を返す", async () => {
    const task = taskRow();
    const state = setup({ rows: [task] });
    const path = `/tasks/${task.id}/decompose`;
    const release = holdNextResponse(state);
    const first = state.post(path, {});
    await vi.waitFor(() => { expect(state.model).toHaveBeenCalledOnce(); });
    expect((await state.post(path, {})).status).toBe(200);
    release({ ...simple, nodes: [action("a", "古い要求")] });
    const conflict = await first;
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "task_changed" });
    expect(task.fm_task_steps.map(step => step.title)).toEqual(["資料を送る"]);
    expect(task.decompose_failed).toBe(false);
    expect(state.rpcBodies).toHaveLength(2);
  });

  it("進捗だけが変化した場合も上書きしない", async () => {
    const row = taskRow();
    const item = fakeNode(row, "完了する");
    project(row);
    const state = setup({ rows: [row], beforePlan: () => { item.done_at = now; } });
    expect((await state.post(`/tasks/${row.id}/decompose`, {})).status).toBe(409);
    expect(row.fm_task_nodes[0]?.done_at).toBe(now);
    expect(row.decompose_failed).toBe(false);
  });

  it("古い要求の失敗は、先に成功した木に反映しない", async () => {
    const task = taskRow();
    const state = setup({ rows: [task] });
    state.model.mockImplementationOnce(() => {
      project(task);
      return Promise.resolve(modelResult({ ...simple, nodes: [] }));
    });
    expect((await state.post(`/tasks/${task.id}/decompose`)).status).toBe(409);
    expect(task.decompose_failed).toBe(false);
  });
});
