import { ACTION_MINUTES, TASK_KIND_TABLE } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { callRule } from "../../src/calls/call-rule-proposal";
import { validCriteria, validNodeText } from "../../src/tasks/task-tree";
import { action, goal, setup, simple, slides } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function keywords(schema: unknown, result = new Set<string>()) {
  const record = z.record(z.string(), z.unknown());
  for (const [key, value] of Object.entries(record.parse(schema))) {
    result.add(key);
    if (key === "properties") {
      for (const property of Object.values(record.parse(value))) keywords(property, result);
    } else if (key === "items") keywords(value, result);
    else if (key === "anyOf") {
      for (const option of z.array(z.unknown()).parse(value)) keywords(option, result);
    }
  }
  return result;
}

describe("モデルに渡す木の形式と受信後の検査", () => {
  it("strict の送信キーワードは既存の通話ルールの部分集合で、文字列・配列には制約を付けない", async () => {
    const state = setup();
    await state.post("/tasks", { title: "資料" });
    const sent = keywords(state.modelInput().schema);
    expect(sent).toEqual(new Set(["$schema", "type", "properties", "required", "additionalProperties", "anyOf", "enum", "items", "description", "minimum", "maximum"]));
    const known = keywords(z.toJSONSchema(callRule));
    expect([...sent].filter(key => !known.has(key))).toEqual([]);
  });

  it("送信するスキーマでも負荷は整数の3段階、分数は保存可能な整数に制限する", async () => {
    const state = setup();
    await state.post("/tasks", { title: "資料" });
    const level = { type: "number", enum: [1, 2, 3] };
    expect(state.modelInput().schema).toMatchObject({ properties: { nodes: { items: { properties: {
      work: { anyOf: [{ properties: {
        cognitive: level, physical: level, emotional: level,
        minutes: { type: "integer", minimum: ACTION_MINUTES.min, maximum: ACTION_MINUTES.max },
      } }, { type: "null" }] },
    } } } } });
  });

  it("言い直しと両方の完了基準に一文の区切り方を指示とスキーマで示す", async () => {
    const state = setup();
    await state.post("/tasks", { title: "資料" });
    const { system, schema } = state.modelInput();
    const sentence = /一文.*句点.*末尾.*1つまで/u;
    expect(system).toMatch(sentence);
    const field = { description: expect.stringMatching(sentence) as string };
    expect(schema).toMatchObject({ properties: {
      goal: field, brief: { properties: { statement: field } },
      nodes: { items: { properties: { doneCriteria: field } } },
    } });
  });

  it("必要な成果だけを待ち、並行できる行動は独立させ、省ける行動は行う場合の順序を残すように伝える", async () => {
    const state = setup();
    await state.post("/tasks", { title: "発表資料を作る" });
    const { system } = state.modelInput();
    expect(system).toMatch(/work\.after .*成果が.*必要.*key だけ/u);
    expect(system).toMatch(/調べ物と素材集め.*並行.*\[\].*一列につなぎません/u);
    expect(system).toMatch(/省ける行動でも、行うなら先に済ませる順序があるとき.*後に続く行動の after にその key を入れます/u);
    expect(system).not.toContain("省ける行動を省けない行動の前提にしません");
  });

  it("省ける見直しを提出の前に置いた木を、順序と省ける印を保って保存する", async () => {
    const state = setup({ answer: { ...simple, nodes: [
      action("draft", "本文を最後まで書く", null, { after: [] }),
      action("review", "友人に読んでもらい指摘を控える", null, { after: ["draft"], skippable: true }),
      action("submit", "提出先に資料を出す", null, { after: ["review"] }),
    ] } });
    const response = await state.post("/tasks", { title: "資料" });
    expect(await response.json()).toMatchObject({ decompose_failed: false });
    expect(state.model).toHaveBeenCalledOnce();
    expect(state.rpcBodies).toMatchObject([{ p_nodes: { nodes: [
      { key: "draft", after: [], skippable: false },
      { key: "review", after: ["draft"], skippable: true },
      { key: "submit", after: ["review"], skippable: false },
    ] } }]);
  });

  it("成果を作る行動と、手元にない資料や指示を入手する行動を忘れないように伝える", async () => {
    const state = setup();
    await state.post("/tasks", { title: "映像を編集する" });
    const { system } = state.modelInput();
    expect(system).toMatch(/完了の基準.*成果.*その工程の行動で.*作ります/u);
    expect(system).toMatch(/入力に無い資料や指示.*入手済み.*必要なら先に.*行動/u);
  });

  it("受信後に親子のキー・工程・題名・完了基準の両端を整えてから照合する", async () => {
    const answer = { ...slides, goal: " 提出済み ", nodes: [
      { ...goal(" g ", " 構成 ", null, " outline "), doneCriteria: " 見出しが並んだ " },
      action(" a ", " 題名を書く ", "  g "),
    ] };
    const state = setup({ answer });
    const response = await state.post("/tasks", { title: "資料", kind: "slides" });
    expect(await response.json()).toMatchObject({ goal: "提出済み", decompose_failed: false });
    expect(state.rpcBodies).toMatchObject([{ p_nodes: { nodes: [
      { key: "g", title: "構成", done_criteria: "見出しが並んだ", phase_key: "outline" },
      { key: "a", title: "題名を書く", parent_key: "g" },
    ] } }]);
  });

  it.each([
    { goal: "" }, { goal: "字".repeat(201) }, { goal: "処方する" },
    { nodes: [action(" ", "資料")] }, { nodes: [action("a/b", "資料")] },
    { nodes: [action("a".repeat(65), "資料")] }, { nodes: [action("a", "字".repeat(121))] },
    { nodes: [action("a", "資料"), action(" a ", "提出")] },
    { nodes: [{ ...goal("g", "資料"), doneCriteria: "字".repeat(401) }, action("a", "読む", "g")] },
    { nodes: [{ ...goal("g", "資料"), doneCriteria: "薬を処方する" }, action("a", "読む", "g")] },
  ])("キー・長さ・内容の不正な応答を保存せず、最初の題名を保つ %#", async invalid => {
    const state = setup({ answer: { ...simple, ...invalid } });
    const title = "健康診断の予約（その2）";
    const response = await state.post("/tasks", { title });
    expect(await response.json()).toMatchObject({ decompose_failed: true, fm_task_nodes: [{ title }] });
    expect(state.rpcBodies).toEqual([]);
  });
});

describe("モデルが生成する題名と完了基準", () => {
  it.each([
    "12/20 ゼミ発表", "1/15 提出", "2026/12/20", "資料 １／４", "1/4 を計算する", "半分", "十分に確認する",
    "百分率", "三分の一", "3時間目の予習", "15分の発表練習", "健康診断の予約", "健康診断を予約する",
    "通院する", "処方箋を受け取る", "睡眠研究の論文を読む", "HealthKit 対応", "/health の確認",
    "No. 1 を解く", "Dr. 〇〇へ送る", "Part 2 を翻訳する", "その2冊を返す", "一部分を分析する",
    "確認はこれで十分", "説明が十分でない箇所を探す", "病気の予防効果を調べる", "接続エラーを診断する",
    "処方箋の有効期限を確認する", "症状が改善するかの調査結果を読む", "表示速度を必ず改善する",
    "Review the sleep study", "Schedule a health check",
  ])("本人の用件を分解に渡し、結果にも使える %s", async title => {
    const state = setup({ answer: { ...simple, goal: title, nodes: [action("a", title)] } });
    const response = await state.post("/tasks", { title });
    expect(state.modelInput().input).toMatchObject({ title });
    expect(await response.json()).toMatchObject({ decompose_failed: false, goal: title, fm_task_nodes: [{ title }] });
  });

  it.each(TASK_KIND_TABLE)("$kind の工程名・作業内容・行動の手本を使える", ({ label, phases }) => {
    expect(validNodeText(label)).toBe(true);
    for (const { name, todo, steps } of phases) {
      expect(validNodeText(name), name).toBe(true);
      expect(validNodeText(todo), todo).toBe(true);
      for (const step of steps) expect(validNodeText(step), step).toBe(true);
      for (const sentence of todo.split("。").filter(Boolean)) expect(validCriteria(sentence), sentence).toBe(true);
    }
  });

  it.each([
    "調査（1/4）", "調査（その 2）", "読むその二", "レポート Part 2", "確認 パート３", "作成（25分）", "作成 ２５ 分",
    "３時間かけて書く", "25分で読む", "目安時間：10分", "資料を読む（サイズ：小）", "Write for 10 minutes",
    "これで治る", "薬を処方する", "風邪と診断する", "病気を予防できる", "頭痛に効く", "運動を推奨する",
    "早めに受診してください", "寝不足なので控える", "睡眠不足が原因だ", "休養を勧める",
    "二十分で完成させる", "十分かけて推敲する", "10分以内に送る", "30分を目安にまとめる",
    "水分を取ってください", "薬を飲みましょう", "睡眠を取るべき", "医師に相談しましょう", "体調が必ず改善する",
    "You should see a doctor", "This will cure your illness",
  ])("モデルによる連番・見積もり・診断や助言を拒む %s", text => {
    expect(validNodeText(text)).toBe(false);
    expect(validCriteria(text)).toBe(false);
  });

  it.each(["読む。書く。", "Read. Write.", "No. 1 を解く。次に送る。"])("二文は検出する %s", text => {
    expect(validCriteria(text)).toBe(false);
  });
});
