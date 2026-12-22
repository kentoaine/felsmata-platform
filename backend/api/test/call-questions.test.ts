import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../src/ai-consent";
import type { AppEnv } from "../src/auth";
import { buildCall, type CallContextInput, type DecisionQuestion } from "../src/call-context";
import { confirmedAnswer } from "../src/call-questions";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { Db } from "../src/db";
import type { Env } from "../src/env";
import { HttpError } from "../src/http";
import { callItemRow, type CallKind, type ProfileRow, type TaskWithTree } from "../src/models";
import { calls } from "../src/routes/calls";
import { fakeNode, fakeReplaceTree, project } from "./fake-task-tree";
import { fakeScheduler } from "./fake-scheduler";

const now = "2026-12-07T09:30:00+09:00";
const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const slidesId = "8b0a8e43-5b2f-4f7e-9a51-0d6f0d1c2a11";
const notesId = "3f0c2f0e-7a44-4d0b-9c1d-5e2b7a6f1c22";
const questionId = "6a1d7c52-0b3e-4f8a-8d27-9c4e1b5a3f33";
const env = {
  CALL_SCHEDULER: fakeScheduler().CALL_SCHEDULER,
  OPENAI_API_KEY: "k", OPENAI_MODEL: "m", ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "agent_1", TIME_ZONE: "Asia/Tokyo",
} as unknown as Env;

const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "テスト", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
  metric_sources: {}, onboarded_at: null,
};

/** 行動が2つある、締切のあるタスク。締切が無ければ今日の案には入らない。 */
function task(id: string, title: string, dueAt: string | null): TaskWithTree {
  const row: TaskWithTree = {
    id, category_id: null, title, goal: "", due_at: dueAt, planned_at: null, load: "normal", status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-07T00:00:00.000Z", completed_at: null, decompose_failed: false,
    kind: "slides", fm_task_nodes: [], fm_task_phases: [], fm_task_steps: [], fm_task_questions: [],
  };
  fakeNode(row, `${title}の構成を決める`);
  fakeNode(row, `${title}を仕上げる`);
  project(row);
  return row;
}

const slides = () => task(slidesId, "発表のスライド", "2026-12-08T18:00:00+09:00");
const notes = () => task(notesId, "読書メモ", null);
const question: DecisionQuestion = { id: questionId, taskId: slidesId, question: "スライドは何枚くらい？", options: ["5枚まで", "10枚前後", "20枚以上"] };

const dayInput = (tasks: TaskWithTree[]): DayPlanInput => ({ now, timeZone: "Asia/Tokyo", profile, level: "steady", events: [], sleep: [], tasks });

async function goalOf(kind: CallKind, tasks: TaskWithTree[], decisionQuestions?: DecisionQuestion[]) {
  const { taskQuestions, currentWindow, ...plan } = await buildDayPlan(dayInput(tasks));
  const input: CallContextInput = {
    kind, now, timeZone: "Asia/Tokyo", profile, plan, currentWindow, taskQuestions, tasks,
    categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [], decisionQuestions,
  };
  const { variables, askedQuestionId } = buildCall(input, () => 0);
  return { goal: variables.call_goal, askedQuestionId };
}

describe("通話の目標に載せる「決めてほしいこと」", () => {
  it.each(["morning", "manual"] as const)("%s は今日の案にあるタスクの質問を1件だけ、選択肢つきで渡す", async kind => {
    const second = { ...question, id: crypto.randomUUID(), question: "どこから始める？", options: ["構成から", "資料集めから"] };
    const { goal, askedQuestionId } = await goalOf(kind, [slides()], [question, second]);
    expect(askedQuestionId).toBe(questionId);
    expect(goal).toContain("「発表のスライド」について決めてほしいことが一つ。「スライドは何枚くらい？」と一度だけ聞き、「5枚まで」「10枚前後」「20枚以上」から選んでもらう。");
    expect(goal).toContain("答えがなければ深追いしない");
    expect(goal).not.toContain("どこから始める");
    expect(goal).not.toMatch(/ゴール|何ができたら/u);
    if (kind === "manual") expect(goal).toContain("本人の用件を優先し、計画の相談になったら「発表のスライド」について");
  });

  it("決めてほしいことがあるときは、同じ通話で不足情報の質問を重ねない", async () => {
    const plain = await goalOf("morning", [slides()]);
    expect(plain.askedQuestionId).toBeUndefined();
    expect(plain.goal).toContain("未確認なら一度だけ");
    const asked = await goalOf("morning", [slides()], [question]);
    expect(asked.goal).not.toContain("未確認なら一度だけ");
    expect(asked.goal.match(/決めてほしいこと/gu)).toHaveLength(1);
  });

  it("今日の案に無いタスクの質問は聞かない", async () => {
    const other = { ...question, taskId: notesId };
    const { goal, askedQuestionId } = await goalOf("morning", [slides(), notes()], [other]);
    expect(askedQuestionId).toBeUndefined();
    expect(goal).not.toContain("決めてほしいこと");
  });

  it.each(["evening", "checkin", "nudge"] as const)("%s では聞かない", async kind => {
    const { goal, askedQuestionId } = await goalOf(kind, [slides()], [question]);
    expect(askedQuestionId).toBeUndefined();
    expect(goal).not.toContain("決めてほしいこと");
  });
});

describe("通話で聞いた質問の答えの確かめ", () => {
  const asked = { id: questionId, task_id: slidesId, question: question.question, options: question.options };
  const lines = ["キャラクター: スライドは何枚くらい？", "本人: 10枚くらいかな", "キャラクター: 10枚前後やな"];

  it("本人の発言に基づく選択肢か、短い自由な答えだけを通す", () => {
    expect(confirmedAnswer(asked, { option: 1, text: null, line: 1 }, lines)).toBe("10枚前後");
    expect(confirmedAnswer(asked, { option: null, text: " 表紙だけ先に作る ", line: 1 }, lines)).toBe("表紙だけ先に作る");
  });

  it.each([
    ["相手の発言を根拠にした答え", { option: 1, text: null, line: 2 }],
    ["文字起こしに無い行", { option: 1, text: null, line: 9 }],
    ["選択肢に無い番号", { option: 3, text: null, line: 1 }],
    ["答えなし", null],
    ["空の自由な答え", { option: null, text: " ", line: 1 }],
    ["長すぎる自由な答え", { option: null, text: "あ".repeat(41), line: 1 }],
    ["体調に触れる自由な答え", { option: null, text: "頭痛がするので少なめにする", line: 1 }],
    ["作業時間の見積もりに触れる自由な答え", { option: null, text: "30分で終わる量にする", line: 1 }],
    ["形の違う答え", { option: "1", line: 1 }],
  ])("%s は通さない", (_, answer) => {
    expect(confirmedAnswer(asked, answer, lines)).toBeUndefined();
  });
});

interface StoredQuestion {
  id: string; task_id: string; position: number; question: string; options: string[];
  answer: string | null; closed_at: string | null; asked_call_id: string | null;
}
interface Item { id: string; call_id: string; item_group: string; title: string; detail: Record<string, unknown>; accepted: boolean | null }

const stored = (overrides: Partial<StoredQuestion> = {}): StoredQuestion => ({
  id: questionId, task_id: slidesId, position: 0, question: question.question, options: question.options,
  answer: null, closed_at: null, asked_call_id: null, ...overrides,
});

const modelRequest = z.object({
  response_format: z.object({ json_schema: z.object({ name: z.string(), schema: z.object({ properties: z.record(z.string(), z.unknown()) }) }) }),
  messages: z.array(z.object({ content: z.string() })),
});

/** 通話・タスク・質問・確認項目を持つ PostgREST の代わり。 */
function setup(options: {
  questions?: StoredQuestion[]; tasks?: TaskWithTree[]; kind?: CallKind; related?: string;
  fail?: (table: string, method: string) => boolean;
} = {}) {
  const tasks = options.tasks ?? [slides()];
  const questions = options.questions ?? [stored()];
  const items: Item[] = [];
  const call = { id: callId, kind: options.kind ?? "morning", conversation_id: null, started_at: "2026-12-07T00:30:00Z", ended_at: null, summary: "" };
  const asked: { name: string; system: string; user: string; fields: string[] }[] = [];
  const answers: Record<string, object> = {};
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const table = pathname.replace("/rest/v1/", "");
    const method = init.method ?? "GET";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    const json = (value: unknown) => Promise.resolve(Response.json(value));
    const filter = (name: string) => searchParams.get(name);
    if (options.fail?.(table, method)) return Promise.resolve(new Response(null, { status: 503 }));
    switch (table) {
      case "fm_profiles":
        return json([{ ...profile, morning_call_auto: true, evening_call_auto: true,
          ai_consent_version: options.related ? AI_CONSENT_VERSION : null, ai_consent_at: options.related ? now : null }]);
      case "rpc/fm_related_task_memories":
        return json([{ id: crypto.randomUUID(), kind: "long", body: options.related, created_at: now, expires_at: null }]);
      case "fm_calls":
        if (method === "PATCH") Object.assign(call, body);
        return json(filter("summary") ? [] : [call]);
      case "fm_tasks": {
        const ids = filter("id");
        const matching = tasks.filter(row => (!ids || ids.includes(row.id)) && row.status === "open");
        if (method === "PATCH") for (const row of matching) Object.assign(row, body);
        return json(filter("select") === "planned_at" ? [] : matching);
      }
      case "fm_task_questions": {
        const matching = questions.filter(row => (!filter("id") || filter("id") === `eq.${row.id}`)
          && (!filter("task_id") || filter("task_id") === `eq.${row.task_id}`)
          && (!filter("closed_at") || row.closed_at === null)
          && (!filter("asked_call_id") || (filter("asked_call_id") === "is.null" ? row.asked_call_id === null : filter("asked_call_id") === `eq.${row.asked_call_id ?? ""}`)));
        if (method === "PATCH") for (const row of matching) Object.assign(row, body);
        return json(matching);
      }
      case "fm_call_items": {
        if (method === "POST") {
          const rows = callItemRow.omit({ id: true, accepted: true }).array().parse(body).map(row => ({ ...row, id: crypto.randomUUID(), accepted: null }));
          items.push(...rows);
          return json(rows);
        }
        if (method === "DELETE") {
          items.splice(0, items.length, ...items.filter(item => item.accepted !== null));
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        const accepted = filter("accepted");
        return json(items.filter(item => accepted === null || (accepted === "is.null" ? item.accepted === null : item.accepted !== null)));
      }
      case "rpc/fm_apply_call_review": {
        const ids = z.object({ p_item_ids: z.string().array() }).parse(body).p_item_ids;
        for (const item of items) item.accepted = ids.includes(item.id) ? true : item.accepted ?? false;
        return json(items.filter(item => ids.includes(item.id)).length);
      }
      case "rpc/fm_save_task_tree":
        return json(fakeReplaceTree(tasks.find(row => row.id === z.object({ p_task_id: z.string() }).parse(body).p_task_id), body));
      default:
        return json([]);
    }
  });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.includes("elevenlabs")) return Promise.resolve(init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ token: "" }));
    const request = modelRequest.parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    const { name, schema } = request.response_format.json_schema;
    asked.push({ name, system: request.messages[0]?.content ?? "", user: request.messages[1]?.content ?? "", fields: Object.keys(schema.properties) });
    return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(answers[name]) } }] }));
  });
  const api = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("db", db);
      c.set("user", { userId: "user-1", accessToken: "" });
      await next();
    })
    .route("/", calls)
    .onError((error, c) => (error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.json({ error: "internal_error" }, 500)));
  const post = (path: string, body: object) => api.request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, env);
  async function startVariables(body: object = { supportsTaskQuestions: true }) {
    const response = await post("/calls", { kind: call.kind, now, events: [], ...body });
    expect(response.status).toBe(201);
    return z.object({ variables: z.object({ call_goal: z.string(), memory: z.string() }) }).parse(await response.json()).variables;
  }
  const start = async (body?: object) => (await startVariables(body)).call_goal;
  async function finish(outcome: object, body: object = { supportsTaskQuestions: true }) {
    answers.call_outcome = { summary: "スライドの枚数を決めた。", items: [], ...outcome };
    const response = await post(`/calls/${callId}/finish`, { transcript, ...body });
    expect(response.status).toBe(200);
    return z.object({ items: callItemRow.array() }).parse(await response.json()).items;
  }
  const apply = (ids: string[]) => post(`/calls/${callId}/apply`, { acceptedIds: ids });
  return { tasks, questions, items, asked, answers, start, startVariables, finish, apply };
}

const transcript = [
  "キャラクター: 発表のスライド、スライドは何枚くらい？",
  "本人: 10枚くらいにしたい",
  "キャラクター: 10枚前後やな。",
].join("\n");
const chosen = { questionAnswer: { option: 1, text: null, line: 1 } };
const tree = {
  kind: "slides", goal: "発表のスライドが提出される", questions: [],
  nodes: [{ key: "a", parentKey: null, title: "10枚ぶんの見出しを並べる", isAction: true, doneCriteria: null, phaseKey: null, work: null }],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("通話の開始で質問を1件だけ渡す", () => {
  it.each([true, false])("質問を聞いた記録の保存可否にかかわらず関連記憶を残す（保存 %s）", async saved => {
    const related = "発表は構成を先に固める";
    const state = setup({ related, fail: (table, method) => !saved && table === "fm_task_questions" && method === "PATCH" });
    const variables = await state.startVariables();
    expect(variables.memory).toContain(related);
    expect(variables.call_goal.includes(question.question)).toBe(saved);
    expect(state.questions[0]?.asked_call_id).toBe(saved ? callId : null);
  });

  it("対応した版には今日の案にあるタスクの質問を渡し、その通話で聞いたと記録する", async () => {
    const state = setup();
    expect(await state.start()).toContain("「スライドは何枚くらい？」と一度だけ聞き");
    expect(state.questions[0]?.asked_call_id).toBe(callId);
  });

  it("一度通話に渡した質問は、次の通話では聞かない", async () => {
    const state = setup();
    await state.start();
    expect(await state.start()).not.toContain("決めてほしいこと");
  });

  it("対応していない版には渡さず、記録もしない", async () => {
    const state = setup();
    expect(await state.start({})).not.toContain("決めてほしいこと");
    expect(state.questions[0]?.asked_call_id).toBeNull();
  });

  it("夜の通話では渡さない", async () => {
    const state = setup({ kind: "evening" });
    expect(await state.start()).not.toContain("決めてほしいこと");
    expect(state.questions[0]?.asked_call_id).toBeNull();
  });

  it.each(["GET", "PATCH"])("質問の %s が失敗しても、質問なしで通話を始める", async failing => {
    const state = setup({ fail: (table, method) => table === "fm_task_questions" && method === failing });
    expect(await state.start()).not.toContain("決めてほしいこと");
    expect(state.questions[0]?.asked_call_id).toBeNull();
  });

  it("画面で答え終えた質問は渡さない", async () => {
    const state = setup({ questions: [stored({ answer: "5枚まで", closed_at: "2026-12-06T00:00:00Z" })] });
    expect(await state.start()).not.toContain("決めてほしいこと");
  });
});

describe("通話で答えた質問を確認画面に出す", () => {
  const asking = () => setup({ questions: [stored({ asked_call_id: callId })] });

  it("本人が選んだ答えを、タスクと質問を指す確認項目にする", async () => {
    const state = asking();
    const items = await state.finish(chosen);
    expect(items).toEqual([expect.objectContaining({
      item_group: "plan", title: "スライドは何枚くらい？ → 10枚前後", accepted: null,
      detail: expect.objectContaining({ taskId: slidesId, taskTitle: "発表のスライド", questionAnswer: { id: questionId, answer: "10枚前後" } }) as unknown,
    })]);
    const outcome = state.asked.find(call => call.name === "call_outcome");
    expect(outcome?.fields).toContain("questionAnswer");
    expect(outcome?.system).toContain("通話の目標で「スライドは何枚くらい？」（選択肢: 0=5枚まで / 1=10枚前後 / 2=20枚以上）と聞いた。");
    expect(outcome?.user).toContain("1: 本人: 10枚くらいにしたい");
    expect(state.questions[0]).toMatchObject({ answer: null, closed_at: null });
  });

  it("選択肢に無い答えは、本人の言葉のまま確認項目にする", async () => {
    const items = await asking().finish({ questionAnswer: { option: null, text: "表紙と目次だけ", line: 1 } });
    expect(items[0]?.title).toBe("スライドは何枚くらい？ → 表紙と目次だけ");
  });

  it.each([
    ["答えが無い", { questionAnswer: null }],
    ["相手の発言を根拠にしている", { questionAnswer: { option: 1, text: null, line: 2 } }],
    ["体調に触れる自由な答え", { questionAnswer: { option: null, text: "頭痛がするので少なめ", line: 1 } }],
  ])("%s ときは確認項目を作らない", async (_, outcome) => {
    expect(await asking().finish(outcome)).toEqual([]);
  });

  it("対応していない版には、答えの抽出も確認項目も足さない", async () => {
    const state = asking();
    expect(await state.finish(chosen, {})).toEqual([]);
    const outcome = state.asked.find(call => call.name === "call_outcome");
    expect(outcome?.fields).not.toContain("questionAnswer");
    expect(outcome?.system).not.toContain("questionAnswer");
  });

  it("この通話で質問を聞いていなければ、答えを抽出しない", async () => {
    const state = setup();
    expect(await state.finish(chosen)).toEqual([]);
    expect(state.asked.find(call => call.name === "call_outcome")?.fields).not.toContain("questionAnswer");
  });

  it("答えたタスクがもう開いていなければ、確認項目を作らない", async () => {
    const done = slides();
    done.status = "done";
    expect(await setup({ tasks: [done], questions: [stored({ asked_call_id: callId })] }).finish(chosen)).toEqual([]);
  });
});

describe("確認した答えの反映", () => {
  async function reviewed() {
    const state = setup({ questions: [stored({ asked_call_id: callId })] });
    const [item] = await state.finish(chosen);
    state.answers.decompose_task_tree = tree;
    return { ...state, itemId: item?.id ?? "" };
  }
  const trees = (state: ReturnType<typeof setup>) => state.asked.filter(call => call.name === "decompose_task_tree");

  it("承認すると質問を閉じ、答えを入力に渡してタスクを分け直す", async () => {
    const state = await reviewed();
    const response = await state.apply([state.itemId]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ applied: 1, answered: 1 });
    expect(state.questions[0]).toMatchObject({ answer: "10枚前後" });
    expect(state.questions[0]?.closed_at).not.toBeNull();
    const [request] = trees(state);
    expect(z.object({ answers: z.unknown() }).parse(JSON.parse(request?.user ?? "{}")).answers)
      .toEqual([{ question: "スライドは何枚くらい？", answer: "10枚前後" }]);
    expect(request?.system).toContain("answers は本人がこのタスクについて答えた内容です。");
    expect(request?.system).toContain("questions は空の配列にします。");
    expect(state.tasks[0]?.fm_task_nodes.map(node => node.title)).toEqual(["10枚ぶんの見出しを並べる"]);
  });

  it("承認しなければ質問を閉じず、分け直しもしない", async () => {
    const state = await reviewed();
    const response = await state.apply([]);
    expect(await response.json()).not.toHaveProperty("answered");
    expect(state.questions[0]).toMatchObject({ answer: null, closed_at: null });
    expect(trees(state)).toEqual([]);
  });

  it("同じ承認を送り直しても、二度は分け直さない", async () => {
    const state = await reviewed();
    await state.apply([state.itemId]);
    const again = await state.apply([state.itemId]);
    expect(again.status).toBe(200);
    expect(await again.json()).not.toHaveProperty("answered");
    expect(trees(state)).toHaveLength(1);
  });

  it("確定済みの行動は、分け直しても残す", async () => {
    const state = await reviewed();
    const row = state.tasks[0];
    const kept = row?.fm_task_nodes[0];
    if (!row || !kept) throw new Error("タスクの行動がない");
    kept.done_at = "2026-12-06T10:00:00Z";
    project(row);
    await state.apply([state.itemId]);
    expect(row.fm_task_nodes.map(node => node.title)).toEqual(["発表のスライドの構成を決める", "10枚ぶんの見出しを並べる"]);
  });

  it("質問を閉じられなくても、ほかの反映は済ませる", async () => {
    const state = setup({
      questions: [stored({ asked_call_id: callId })],
      fail: (table, method) => table === "fm_task_questions" && method === "PATCH",
    });
    const [item] = await state.finish(chosen);
    const response = await state.apply([item?.id ?? ""]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ applied: 1 });
    expect(trees(state)).toEqual([]);
  });
});
