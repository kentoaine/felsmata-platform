import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { TaskWithTree } from "../../src/models";
import { containsPersonalData } from "../../src/ai/personal-data";
import { checkedQuestions, validAssumption } from "../../src/tasks/task-questions";
import { fakeNode, project } from "./fake-task-tree";
import { documents, namedPerson, values } from "../ai/personal-data-cases";
import { action, goal, modelResult, now, setup, simple, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const report = {
  ...simple,
  goal: "課題文と照らして本文の抜けがない",
  brief: { statement: "河川演習の観察記録を図入りのレポートにまとめる", deliverable: "図を添えたレポート", assumptions: ["図は一枚"] },
  nodes: [
    action("read", "配布資料の設問と提出条件を抜き出す", null, { after: [], needs: ["配布資料"] }),
    action("plot", "観察記録から水位の図を起こす", null, { after: ["read"], needs: ["観察記録"], minutes: 30 }),
    action("write", "水位の図から読み取れる変化を書く", null, { after: ["plot"], aiAssist: "prep", minutes: 45 }),
    action("colors", "図の配色をそろえる", null, { after: ["plot"], skippable: true }),
    action("check", "設問と本文を照らして抜けを直す"),
  ],
};

const requestBody = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) });
function messages(init: RequestInit | undefined) {
  if (typeof init?.body !== "string") throw new Error("missing request");
  return requestBody.parse(JSON.parse(init.body)).messages;
}

function violations(state: ReturnType<typeof setup>) {
  const repair = messages(state.model.mock.calls[1]?.[1])[2];
  return z.object({ violations: z.array(z.object({ code: z.string(), path: z.string(), fix: z.string() })) })
    .parse(JSON.parse(repair?.content ?? "null")).violations;
}

describe("本人に見せる計画と外部に渡す文", () => {
  it.each(documents)("名称だけなら計画に残す %#", async value => {
    const brief = { statement: value, deliverable: value, assumptions: [value] };
    const nodes = [{ ...goal("g", "書類をそろえる"), doneCriteria: value }, action("a", value, "g", { needs: [value] })];
    const state = setup({ answer: { ...simple, brief, goal: value, nodes } });
    const result = await state.post("/tasks", { title: "申請の準備" });
    expect(await result.json()).toMatchObject({ decompose_failed: false, brief, goal: value,
      fm_task_nodes: [{ done_criteria: value }, { title: value, needs: [value] }] });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it.each(values)("値は計画のどの欄にも残さず質問と選択肢からも除く %#", async value => {
    const brief = { statement: value, deliverable: value, assumptions: [value] };
    const nodes = [{ ...goal("g", "書類をそろえる"), doneCriteria: value }, action("a", value, "g", { needs: [value] })];
    const questions = [{ text: value, options: ["書面", "電子"] }, { text: "どの書類？", options: [value, "別紙"] }];
    const state = setup({ answer: { ...simple, brief, goal: value, nodes, questions } });
    await state.post("/tasks", { title: "申請の準備" });
    expect(state.rpcBodies).toEqual([]);
    const issues = violations(state);
    expect(issues.map(v => v.path).sort()).toEqual([
      "brief.assumptions.0", "brief.deliverable", "brief.statement", "goal",
      "nodes.0.doneCriteria", "nodes.1.title", "nodes.1.work.needs.0", "questions.0.text", "questions.1.options.0",
    ]);
    for (const issue of issues) {
      expect(issue.code).toBe("personal_data");
      expect(issue.fix).toContain("書類名や役割");
      expect(issue.fix).not.toContain(value);
    }
    expect(checkedQuestions(questions)).toEqual([]);
    expect(containsPersonalData(value)).toBe(true);
  });

  it.each([namedPerson, "Dr. Ficta"])("題名にある人名は生成した計画と質問に残せる %#", async name => {
    const title = name + "に資料を送る";
    const brief = { statement: title, deliverable: name + "宛の資料", assumptions: [name + "に渡す"] };
    const nodes = [{ ...goal("g", "書類をそろえる"), doneCriteria: title }, action("a", title, "g", { needs: [name] })];
    const questions = [{ text: name + "への渡し方は？", options: [name + "に手渡し", "郵送"] }];
    const state = setup({ answer: { ...simple, goal: title, brief, nodes, questions } });
    const result = await state.post("/tasks", { title });
    expect(await result.json()).toMatchObject({ decompose_failed: false, brief, goal: title,
      fm_task_nodes: [{ done_criteria: title }, { title, needs: [name] }],
      fm_task_questions: [{ question: questions[0]?.text, options: questions[0]?.options }] });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("生成した質問と本人の訂正では書類名を許し、値を除く", () => {
    const question = "学籍番号の確認に何を使う？";
    const options = ["学生証", "マイナンバーカード"];
    expect(checkedQuestions([{ text: question, options }])).toEqual([{ question, options }]);
    for (const text of [question, "会員番号", "マイナンバーカード", "個人番号", "認証情報は開発者本人が用意する"]) {
      expect(containsPersonalData(text)).toBe(false);
      expect(validAssumption(text)).toBe(true);
    }
    expect(validAssumption("暗証番号は誕生日と同じ")).toBe(false);
  });

  it("再分解の要求では本人の題名・目的・残す節・答えを伏せずに使う", async () => {
    const row = taskRow({ title: "架空さんの書類を預かる", goal: "架空さんがマイナンバーカードを受け取った" });
    const fixed = fakeNode(row, "架空さんに学籍番号を確かめる", { origin: "user" });
    const questions = [
      { question: "どの書類？", answer: "架空さんの会員番号の分かる書類" },
      { question: "架空さんの個人番号を確認した？", answer: "未確認" },
      { question: "どう提出する？", answer: "郵送" },
    ].map((q, position) => ({ ...q, id: crypto.randomUUID(), task_id: row.id, position, options: [], closed_at: now }));
    const state = setup({ rows: [row], questions });
    const result = await state.post("/tasks/" + row.id + "/decompose", {});
    const input = state.modelInput().input;
    expect(input).toMatchObject({ title: row.title, goal: row.goal, fixed: [{ key: "fixed_1", title: fixed.title }],
      answers: questions.map(({ question, answer }) => ({ question, answer })) });
    expect(await result.json()).toMatchObject({ decompose_failed: false, goal: row.goal,
      fm_task_nodes: [{ id: fixed.id, title: fixed.title }, { title: "資料を送る" }] });
  });
});

describe("一度の分解で得た理解と行動", () => {
  it("金曜締切の「レポート」を確認済みの記憶で具体化し、保存した依存・省略可否・条件を詳細で読める", async () => {
    const row = taskRow({
      title: "レポート", due_at: "2026-12-11T14:59:00.000Z", planned_at: "2026-12-10T03:00:00.000Z",
      source: "import", origin: { kind: "document", label: "課題", excerpt: "河川演習のレポートを1600字で。抜粋だけの合言葉" },
    });
    const fact = { id: crypto.randomUUID(), kind: "long", body: "河川演習では観察記録から水位を図にする", expires_at: null,
      context_kind: "fact", context: null, created_at: now };
    const state = setup({ rows: [row], answer: report, context: { related: [fact] },
      env: { ANTHROPIC_API_KEY: "fixture", ANTHROPIC_MODEL: "fixture" } });
    const path = "/tasks/" + row.id;
    const result = await (await state.post(path + "/decompose", {})).json<TaskWithTree>();
    expect(result).toMatchObject({ decompose_failed: false, brief: report.brief, title: "レポート" });
    expect(result.fm_task_questions.map(q => q.question)).toEqual(["どんなレポート？"]);
    expect(state.model).toHaveBeenCalledOnce();
    expect(state.model.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/chat/completions");
    expect(state.modelInput().input).toMatchObject({ title: "レポート", goal: "", context: {
      memories: [{ body: fact.body }], excerpt: "河川演習のレポートを1600字で。抜粋だけの合言葉",
    } });
    expect(state.model.mock.calls[0]?.[1].body).not.toMatch(/2026-12|due_at|planned_at|actual_seconds|multiplier/u);
    expect(state.requested.join(" ")).not.toContain("fm_action_actuals");
    expect(state.rpcBodies).toMatchObject([{ p_nodes: { brief: report.brief, nodes: [
      { after: [], needs: ["配布資料"] }, { after: ["read"] }, { after: ["plot"] }, { skippable: true }, { key: "check" },
    ] } }]);
    const [read, plot, write, optional, last] = result.fm_task_nodes;
    expect(read).toMatchObject({ after: [], needs: ["配布資料"], skippable: false });
    expect(plot).toMatchObject({ after: [read?.id], minutes: 30, needs: ["観察記録"] });
    expect(write).toMatchObject({ after: [plot?.id], ai_assist: "prep", minutes: 45 });
    expect(optional).toMatchObject({ after: [plot?.id], skippable: true, needs: [] });
    expect(last).not.toHaveProperty("after");
    expect(row.fm_task_nodes[2]?.after_ids).toEqual([plot?.id]);
    expect(await (await state.send(path, "GET")).json()).toEqual(result);
  });

  it("本人が訂正した前提で作成直後でも分け直せる。分類待ちでも止めず、訂正はモデルの推測より優先する", async () => {
    const row = taskRow({ title: "レポート", brief: report.brief, created_at: new Date().toISOString() });
    fakeNode(row, "配布資料を開く");
    const questions = [{ id: crypto.randomUUID(), task_id: row.id, question: "どんなレポート？", position: 0,
      options: ["設問を解く", "実験と考察", "文章で論じる"], answer: null, closed_at: null }];
    const answer = { ...report, kind: "report" };
    const state = setup({ rows: [row], questions, answer });
    const assumptions = ["文章で論じる", "図は二枚"];
    const path = "/tasks/" + row.id + "/decompose";
    const result = await (await state.post(path, { assumptions })).json<TaskWithTree>();
    expect(state.modelInput().input).toMatchObject({ title: "レポート", goal: "", assumptions, kind: "report" });
    expect(state.model.mock.calls[0]?.[1].body).not.toContain("図は一枚");
    expect(result.brief?.assumptions).toEqual(assumptions);
    expect(result.fm_task_questions).toHaveLength(1);
    expect(row.brief?.assumptions).toEqual(assumptions);
    expect(state.rpcBodies).toHaveLength(1);
    const cleared = await (await state.post(path, { assumptions: [] })).json<TaskWithTree>();
    expect(cleared.brief?.assumptions).toEqual([]);
    expect(state.rpcBodies).toHaveLength(2);
  });

  it("前回の前提を自動の再生成には渡さない", async () => {
    const row = taskRow({ brief: report.brief });
    const state = setup({ rows: [row] });
    await state.post("/tasks/" + row.id + "/decompose", {});
    expect(state.modelInput().input).not.toHaveProperty("assumptions");
    expect(state.model.mock.calls[0]?.[1].body).not.toContain("図は一枚");
  });

  it.each([[" "], ["あ".repeat(201)], ["一", "二", "三", "四"], ["作業時間は20分"], ["金曜日に作業"], ["2026-12-11"]])(
    "訂正が上限や送信範囲を外れるときは送らない %#", async (...assumptions) => {
      const row = taskRow();
      const state = setup({ rows: [row] });
      expect((await state.post("/tasks/" + row.id + "/decompose", { assumptions })).status).toBe(400);
      expect(state.model).not.toHaveBeenCalled();
      expect(state.rpcBodies).toEqual([]);
    },
  );

  it("訂正後に2回とも検査に落ちたら、元の木と本人の訂正を残す", async () => {
    const row = taskRow({ brief: report.brief });
    const first = fakeNode(row, "手元の資料を開く");
    const state = setup({ rows: [row], answer: { ...report, nodes: [action("a", "調べる")] } });
    const assumptions = ["図は二枚"];
    const result = await (await state.post("/tasks/" + row.id + "/decompose", { assumptions })).json<TaskWithTree>();
    expect(result).toMatchObject({ decompose_failed: true, fm_task_nodes: [{ id: first.id }], brief: { ...report.brief, assumptions } });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(state.rpcBodies).toEqual([]);
  });

  it("確定済みの行動だけで足りるときも木に触れず理解を保存する", async () => {
    const row = taskRow();
    const fixed = fakeNode(row, "本文を書く", { origin: "user" });
    const state = setup({ rows: [row], answer: { ...simple, nodes: [] } });
    const result = await (await state.post("/tasks/" + row.id + "/decompose", { assumptions: ["本文だけ"] })).json<TaskWithTree>();
    expect(state.rpcBodies).toEqual([]);
    expect(result).toMatchObject({ brief: { assumptions: ["本文だけ"] }, fm_task_nodes: [{ id: fixed.id }], decompose_failed: false });
  });
});

describe("分解の検査と一度だけの直し", () => {
  it("トークンの渡し方を説明する具体的な行動をそのまま保存する", async () => {
    const title = "起動手順と設定項目（トークンは環境変数で渡す）を README に書く";
    const state = setup({ answer: { ...simple, nodes: [action("a", title)] } });
    const result = await state.post("/tasks", { title: "ボットの開発" });
    expect(await result.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: [{ title }] });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("型が違う項目が混ざっても読めた文の違反を同じ修正依頼で返す", async () => {
    const state = setup();
    const node = action("a", "調べる", "g", { physical: 0 });
    state.model.mockResolvedValueOnce(modelResult({
      ...simple, goal: "読む。出す。",
      brief: { statement: "薬を処方する", deliverable: "体温37.5度", assumptions: [null, "20分で書く"] },
      nodes: [
        { ...goal("g", "資料"), doneCriteria: "書く。直す。" },
        { ...node, work: { ...node.work, needs: [42, "会員番号はA1234"] } }, null,
      ],
      questions: [{ text: "会員番号はA1234？", options: ["書面", "心拍 80bpm"] }],
    }));
    const response = await state.post("/tasks", { title: "資料を準備する" });
    expect(await response.json()).toMatchObject({ decompose_failed: false });
    expect(state.model).toHaveBeenCalledTimes(2);
    const issues = violations(state);
    expect(Object.fromEntries(issues.map(v => [v.path, v.code]))).toMatchObject({
      "nodes.1.work.physical": "invalid_value", "nodes.2": "invalid_type", "nodes.1.work.needs.0": "invalid_type",
      "brief.assumptions.0": "invalid_type", goal: "goal", "brief.statement": "brief",
      "brief.deliverable": "personal_data", "brief.assumptions.1": "brief", "nodes.0.doneCriteria": "criteria",
      "nodes.1.title": "vague_action", "nodes.1.work.needs.1": "personal_data",
      "questions.0.text": "personal_data", "questions.0.options.1": "personal_data",
    });
    expect(JSON.stringify(issues)).not.toMatch(/A1234|37\.5度|80bpm/u);
  });

  it("質問だけに個人の値が残っても、二度目で止めて保存しない", async () => {
    const questions = [{ text: "どこへ送る？", options: ["書面", "fixture@example.invalid"] }];
    const state = setup({ answer: { ...simple, questions } });
    const result = await state.post("/tasks", { title: "申請の準備" });
    expect(await result.json()).toMatchObject({ decompose_failed: true });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(violations(state)).toMatchObject([{ code: "personal_data", path: "questions.0.options.1" }]);
    expect(state.rpcBodies).toEqual([]);
  });

  it("直す欄と生成値ごとに一文・助言・時間・個人の値・あいまいさを伝える", async () => {
    const state = setup();
    state.model.mockResolvedValueOnce(modelResult({
      ...simple, goal: "開く。閉じる。",
      brief: { statement: "作る。出す。", deliverable: "運動を推奨する", assumptions: ["資料は配布済み", "25分で読む"] },
      nodes: [{ ...goal("g", "資料"), doneCriteria: "読む。書く。" },
        action("a", "調べる", "g", { needs: ["資料", "会員番号はA1234", "休養を勧める"] })],
    }));
    await state.post("/tasks", { title: "本人だけの題名", goal: "入力の完了基準" });
    const issues = violations(state);
    for (const [code, path, value, rule] of [
      ["goal", "goal", "開く。閉じる。", "一文"], ["brief", "brief.statement", "作る。出す。", "一文"],
      ["brief", "brief.deliverable", "運動を推奨する", "助言"], ["brief", "brief.assumptions.1", "25分で読む", "所要時間"],
      ["criteria", "nodes.0.doneCriteria", "読む。書く。", "一文"], ["vague_action", "nodes.1.title", "調べる", "あいまい"],
      ["needs", "nodes.1.work.needs.2", "休養を勧める", "助言"],
    ] as const) {
      const fix = issues.find(v => v.code === code && v.path === path)?.fix;
      expect(fix).toContain(value);
      expect(fix).toContain(rule);
    }
    expect(issues.find(v => v.path === "nodes.1.work.needs.1")).toMatchObject({ code: "personal_data" });
    expect(JSON.stringify(issues)).not.toMatch(/本人だけの題名|入力の完了基準|資料は配布済み|A1234/u);
  });

  it("範囲外の工程と記述を一つずつ指し、本人の入力は引用しない", async () => {
    const state = setup({ answer: { ...simple, kind: "exam", goal: "復習を終えた" } });
    state.model.mockResolvedValueOnce(modelResult({
      ...simple, kind: "exam", goal: "持ち込み資料ができた",
      brief: { ...simple.brief, statement: "持ち込みノートを作る", deliverable: "持ち込みメモ" },
      nodes: [{ ...goal("g", "要点をまとめる", null, "sheet"), doneCriteria: "持ち込みシートが揃う" },
        action("a", "持ち込み資料を清書する", "g")],
    }));
    await state.post("/tasks", { title: "統計学の期末試験の勉強", kind: "exam" });
    const issues = violations(state).filter(v => v.code === "scope");
    for (const [path, value] of Object.entries({
      goal: "持ち込み資料ができた", "brief.statement": "持ち込みノートを作る", "brief.deliverable": "持ち込みメモ",
      "nodes.0.phaseKey": "sheet", "nodes.0.doneCriteria": "持ち込みシートが揃う", "nodes.1.title": "持ち込み資料を清書する",
    })) {
      const fix = issues.find(v => v.path === path)?.fix;
      expect(fix).toContain(value);
      expect(fix).toContain("範囲");
    }
    expect(JSON.stringify(issues)).not.toContain("統計学");
  });

  const titleWithId = "会員番号はA1234のレポート";

  it("最初の分解要求に本人が入力した題名と目的をそのまま含める", async () => {
    const state = setup();
    const input = { title: titleWithId, goal: "会員番号はA1234の書類が届いた" };
    await state.post("/tasks", input);
    expect(state.modelInput().input).toMatchObject(input);
  });

  it("分類待ちの共通工程が使えないときも違反の指示に本人の題名や値を引用しない", async () => {
    const state = setup({ answer: { ...simple, nodes: [action("a", "課題文を開く")] } });
    state.model.mockResolvedValueOnce(modelResult({ ...simple, kind: "report",
      nodes: [goal("g", "テーマを決める", null, "theme"), action("a", "資料を送る", "g")] }));
    const result = await state.post("/tasks", { title: titleWithId });
    expect(await result.json()).toMatchObject({ decompose_failed: false, title: titleWithId });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(violations(state))).not.toMatch(/会員番号|A1234/u);
    expect(violations(state)).toMatchObject([
      { code: "scope", path: "kind", fix: expect.stringContaining("report") as string },
      { code: "scope", path: "nodes.0.phaseKey", fix: expect.stringContaining("theme") as string },
      { code: "scope", path: "nodes.1.title", fix: expect.stringContaining("資料を送る") as string },
    ]);
  });

  it("本人の題名から番号を写した行動が修正後も残れば、生成した木を保存しない", async () => {
    const state = setup({ answer: { ...simple, nodes: [action("a", titleWithId + "を出す")] } });
    const result = await state.post("/tasks", { title: titleWithId });
    expect(await result.json()).toMatchObject({ decompose_failed: true, title: titleWithId });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(violations(state)).toMatchObject([{ code: "personal_data", path: "nodes.0.title" }]);
    expect(JSON.stringify(violations(state))).not.toMatch(/会員番号|A1234/u);
    expect(state.rpcBodies).toEqual([]);
  });

  it.each([1, 0])("題名と目的から番号だけを写した文も引用せず、型の違反とまとめて返す (負荷 %i)", async physical => {
    const state = setup({ answer: { ...simple,
      nodes: [action("a", "A1234を15分で記入する", null, { physical, needs: ["Ｂ５６７８"] })],
      questions: [{ text: "A1234の記載は？", options: ["B5678", "別紙"] }],
    } });
    const result = await state.post("/tasks", { title: titleWithId, goal: "学籍番号はB5678の申請を済ませる" });
    expect(await result.json()).toMatchObject({ decompose_failed: true });
    const issues = violations(state);
    expect(issues.filter(v => v.code === "personal_data").map(v => v.path)).toEqual([
      "nodes.0.title", "nodes.0.work.needs.0", "questions.0.text", "questions.0.options.0",
    ]);
    expect(issues.some(v => v.path === "nodes.0.work.physical")).toBe(physical === 0);
    expect(JSON.stringify(issues).normalize("NFKC")).not.toMatch(/A1234|B5678/u);
    expect(state.rpcBodies).toEqual([]);
  });

  it.each([
    ["api_key=fixture2 を設定する", "fixture2を設定する"],
    ["api_key = fixture2 を設定する", "設定欄=fixture2 と書く"],
    ["api_key%3Dfixture2 の資料", "fixture2.txt を開く"],
  ])("設定名を省いた認証の値が残っていれば木を保存しない %#", async (title, generated) => {
    const state = setup({ answer: { ...simple, nodes: [action("a", generated)] } });
    const result = await state.post("/tasks", { title });
    expect(await result.json()).toMatchObject({ decompose_failed: true });
    expect(violations(state)).toMatchObject([{ code: "personal_data", path: "nodes.0.title" }]);
    expect(JSON.stringify(violations(state))).not.toContain("fixture2");
  });

  it("商品コードや会員番号と一部だけ一致する別の記号は計画に残す", async () => {
    const title = "商品コード A12345 の在庫を確認する";
    const state = setup({ answer: { ...simple, nodes: [action("a", title, null, { needs: ["項目 = 値"] })] } });
    const result = await state.post("/tasks", { title, goal: "会員番号はA1234、api_key = fixture2 で注文済み" });
    expect(await result.json()).toMatchObject({ decompose_failed: false, fm_task_nodes: [{ title, needs: ["項目 = 値"] }] });
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("別の違反でも同じ欄に書かれた題名や値は引用しない", async () => {
    const title = "会員番号はA1234の試験勉強";
    const state = setup({ answer: { ...simple, kind: "exam", nodes: [
      { ...action("a", title + "で持ち込み資料を清書する"), doneCriteria: title },
    ] } });
    await state.post("/tasks", { title, kind: "exam" });
    const issues = violations(state);
    expect(issues.some(v => v.code === "scope")).toBe(true);
    expect(issues.some(v => v.code === "criteria")).toBe(true);
    expect(JSON.stringify(issues)).not.toMatch(/会員番号|A1234/u);
  });

  it("最初の生成中に同意が失効したら、本人の文脈を修正依頼に再送しない", async () => {
    const context = { consent: true, categories: [{ name: "演習" }] };
    const state = setup({ context });
    state.model.mockImplementationOnce(() => {
      context.consent = false;
      return Promise.resolve(modelResult({ ...simple, nodes: [action("a", "進める")] }));
    });
    const response = await state.post("/tasks", { title: "資料", categoryId: crypto.randomUUID() });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ decompose_failed: true, fm_task_nodes: [{ title: "資料" }] });
    expect(state.modelInput().input).toMatchObject({ context: { category: "演習" } });
    expect(state.model).toHaveBeenCalledOnce();
    expect(state.rpcBodies).toEqual([]);
  });

  it("木の順を暗黙に使う行動との循環を理由付きで返し、直った木だけを保存する", async () => {
    const bad = { ...simple, nodes: [
      action("a", "設問を開く", null, { after: ["b"] }), action("b", "設問を抜き出す"),
    ] };
    const state = setup({ answer: simple });
    state.model.mockResolvedValueOnce(modelResult(bad));
    const result = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
    expect(result.decompose_failed).toBe(false);
    expect(state.model).toHaveBeenCalledTimes(2);
    const first = messages(state.model.mock.calls[0]?.[1]);
    const repaired = messages(state.model.mock.calls[1]?.[1]);
    expect(repaired.slice(0, 2)).toEqual(first);
    const repair = z.object({
      previousOutput: z.unknown(), violations: z.array(z.object({ code: z.string(), path: z.string(), fix: z.string() })),
    }).parse(JSON.parse(repaired[2]?.content ?? "null"));
    expect(repair).toMatchObject({ previousOutput: bad, violations: [{ code: "dependency_cycle", path: "nodes" }] });
    expect(repair.violations[0]?.fix).toContain("循環");
    expect(state.rpcBodies).toHaveLength(1);
    expect(result.fm_task_nodes.map(n => n.title)).toEqual(["資料を送る"]);
  });

  it.each([
    [action("a", "設問を開く", null, { after: ["other"] })],
    [action("a", "設問を開く", null, { after: [crypto.randomUUID()] })],
    [action("a", "設問を開く", null, { after: ["a"] })],
    [goal("g", "構成"), action("a", "設問を開く", "g", { after: ["g"] })],
    [action("a", "設問を開く", null, { after: ["b", "b"] }), action("b", "要件を書く", null, { after: [] })],
    [action("a", "設問を開く", null, { after: ["b"] }), action("b", "要件を書く", null, { after: ["a"] })],
    [action("a", "設問を開く", null, { needs: ["一", "二", "三", "四"] })],
    [action("a", "設問を開く", null, { needs: [""] })],
    [action("a", "設問を開く", null, null)],
    [action("a", "調べる。")], [action("a", "進める")], [action("a", "作業する")],
    Array.from({ length: 14 }, (_, i) => action("a" + String(i), "設問" + String(i) + "の回答を書く", null, { minutes: 180 })),
  ])("依存・必要条件・見積もり・具体性の違反を保存しない %#", async (...nodes) => {
    const state = setup({ answer: { ...simple, nodes } });
    const result = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
    expect(result).toMatchObject({ decompose_failed: true, fm_task_nodes: [{ title: "資料" }] });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(state.rpcBodies).toEqual([]);
  });

  it("表記ゆれを統合すると消えてしまう循環も修正の対象にする", async () => {
    const state = setup({ answer: { ...simple, nodes: [
      action("a", "設問を抜き出す", null, { after: [] }),
      action("alias", " 設問を抜き出す ", null, { after: ["draft"] }),
      action("draft", "回答の下書きを作る", null, { after: ["alias"] }),
    ] } });
    const task = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
    expect(task.decompose_failed).toBe(true);
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(state.rpcBodies).toEqual([]);
  });

  it("元の出力は循環しなくても、表記ゆれを統合して自分を待つ行動になるなら保存しない", async () => {
    const state = setup({ answer: { ...simple, nodes: [
      action("a", "図Ａを描く", null, { after: ["alias"] }), action("alias", "図Aを描く", null, { after: [] }),
    ] } });
    await state.post("/tasks", { title: "資料" });
    expect(state.model).toHaveBeenCalledTimes(2);
    expect(messages(state.model.mock.calls[1]?.[1])[2]?.content).toContain("dependency_cycle");
    expect(state.rpcBodies).toEqual([]);
  });

  it("確定した行動と、統合した重複の行動を参照でき、修正依頼に内部 ID を出さない", async () => {
    const row = taskRow();
    const fixed = fakeNode(row, "原稿を確認する", { origin: "user" });
    project(row);
    const state = setup({ rows: [row], answer: { ...simple, nodes: [
      action("a", "見出しを並べる", null, { after: ["fixed_1"] }),
      action("alias", " 見出しを並べる ", null, { after: ["fixed_1"] }),
      action("b", "本文を書き出す", null, { after: ["alias"] }),
    ] } });
    state.model.mockResolvedValueOnce(modelResult({ ...simple, nodes: [action("a", "調べる")] }));
    const result = await (await state.post("/tasks/" + row.id + "/decompose", {})).json<TaskWithTree>();
    expect(result.fm_task_nodes).toMatchObject([
      { id: fixed.id }, { after: [fixed.id] }, { after: [result.fm_task_nodes[1]?.id] },
    ]);
    for (const [, init] of state.model.mock.calls) expect(init.body).not.toContain(fixed.id);
  });

  it("独立する行動を後ろに書いた場合は前方から参照できる", async () => {
    const state = setup({ answer: { ...simple, nodes: [
      action("a", "資料を提出する", null, { after: ["b"], skippable: true, aiAssist: "prep" }),
      action("b", "資料をそろえる", null, { after: [] }),
    ] } });
    const result = await (await state.post("/tasks", { title: "資料" })).json<TaskWithTree>();
    expect(result.fm_task_nodes[0]).toMatchObject({ after: [result.fm_task_nodes[1]?.id], ai_assist: "none", skippable: false });
  });
});

it("別の木で参照する未完了の AI 工程と祖先を固定し、ID をモデルへ渡さない", async () => {
  const row = taskRow();
  const parent = fakeNode(row, "構成", { is_action: false, done_criteria: "図が揃う" });
  const linked = fakeNode(row, "図を用意する", { parent_id: parent.id });
  project(row);
  const state = setup({ rows: [row], linkedNodes: [linked.id] });
  const response = await state.post("/tasks/" + row.id + "/decompose", { force: true });
  expect(state.modelInput().input).toMatchObject({ fixed: [{ title: parent.title }, { title: linked.title, done: false }] });
  expect(JSON.stringify(state.modelInput().input)).not.toContain(linked.id);
  expect((await response.json<TaskWithTree>()).fm_task_nodes).toContainEqual(expect.objectContaining({ id: linked.id, origin: "ai" }));
});
