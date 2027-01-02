import { Hono } from "hono";
import { vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import { HttpError } from "../../src/http";
import { taskWithTree, type TaskWithTree } from "../../src/models";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { tasks } from "../../src/routes/tasks";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeEditNode, fakeNode, fakeReplaceTree, project } from "./fake-task-tree";

export const now = "2026-12-09T08:00:00.000Z";
export function taskRow(overrides: Partial<TaskWithTree> = {}): TaskWithTree {
  return {
    id: crypto.randomUUID(), title: "発表の資料", goal: "", load: "normal", status: "open", source: "manual",
    category_id: null, due_at: null, created_at: now, updated_at: now, completed_at: null, decompose_failed: false,
    kind: null, quantity: null, estimate_minutes: null, estimate_source: null, estimate_scale: null,
    fm_task_steps: [], fm_task_phases: [], fm_task_nodes: [], fm_task_questions: [], ...overrides,
  };
}

const smallWork = {
  after: null as string[] | null, skippable: false, needs: Array<string>(),
  minutes: 10, cognitive: 1, physical: 1, emotional: 1, splittable: false, aiAssist: "none", place: null as string | null,
};
export function action(key: string, title: string, parentKey: string | null = null, work: Partial<typeof smallWork> | null = {}) {
  return {
    key, parentKey, title, isAction: true, doneCriteria: null, phaseKey: null, work: work && { ...smallWork, ...work },
  };
}
export function goal(key: string, title: string, parentKey: string | null = null, phaseKey: string | null = null) {
  return { key, parentKey, title, isAction: false, doneCriteria: `${title}が揃う`, phaseKey, work: null };
}
const brief = { statement: "必要な資料を整える", deliverable: "資料", assumptions: [] };
export const simple = { brief, goal: "提出が済んでいる", kind: null, nodes: [action("a", "資料を送る")], questions: [] as object[] };
export const slides = {
  brief, kind: "slides", goal: "発表の資料が提出される",
  nodes: [goal("g", "構成", null, "outline"), action("a", "見出しを並べる", "g"), action("b", "資料を送る")],
  questions: [] as object[],
};

interface Options {
  linkedNodes?: string[];
  rows?: TaskWithTree[];
  weights?: { kind: string; phase_key: string; source: string; skip: boolean; multiplier: number; updated_at: string }[];
  answer?: object;
  beforePlan?: (task: TaskWithTree) => void;
  failPlan?: "network" | "database" | "read" | "link_cycle";
  failFirstAction?: boolean;
  context?: {
    consent?: boolean;
    consentVersion?: string;
    related?: object[];
    categories?: object[];
    archived?: object[];
    answers?: object[];
    fail?: string;
    slow?: string;
  };
  env?: Record<string, string>;
  questions?: StoredQuestion[];
}

export interface StoredQuestion {
  id: string; task_id: string; position: number; question: string; options: string[];
  answer: string | null; closed_at: string | null;
}
const newQuestion = z.strictObject({ task_id: z.uuid(), position: z.number().int(), question: z.string(), options: z.string().array() });
const closing = z.strictObject({ answer: z.string().nullable(), closed_at: z.iso.datetime() });

export const consented = { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: now };

export function modelResult(value: object) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
}

export function setup(options: Options = {}) {
  const rows = options.rows ?? [];
  const rpcBodies: unknown[] = [];
  const edited: unknown[] = [];
  const requested: string[] = [];
  const searches: unknown[] = [];
  const queries: string[] = [];
  const embedded: unknown[] = [];
  const questions = options.questions ?? [];
  const showOpenQuestions = () => {
    for (const row of rows) {
      row.fm_task_questions = questions.filter(q => q.task_id === row.id && q.closed_at === null)
        .map(({ id, question, options: choices, position }) => ({ id, question, options: choices, position }));
    }
  };
  showOpenQuestions();
  const scheduler = fakeScheduler();
  const db = new Db("https://example.invalid", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    const table = pathname.slice("/rest/v1/".length);
    requested.push(`${init.method ?? "GET"} ${table}`);
    queries.push(`${table}?${decodeURIComponent(searchParams.toString())}`);
    const json = (data: unknown) => Promise.resolve(Response.json(data));
    const filter = (name: string) => searchParams.get(name)?.slice(3);
    const matches = rows.filter(row => !filter("id") || filter("id") === row.id);
    const context = options.context;
    if (context?.fail === table) return Promise.resolve(new Response(null, { status: 503 }));
    if (context?.slow === table) return new Promise<Response>(() => undefined);
    if (table === "fm_profiles") return json(context?.consent === false || !context ? [] : [{
      ...consented, ai_consent_version: context.consentVersion ?? consented.ai_consent_version,
    }]);
    if (table === "fm_categories") return json(context?.categories ?? []);
    if (table === "rpc/fm_related_task_memories") {
      searches.push(body);
      return json(context?.related ?? []);
    }
    if (table === "fm_protected_link_nodes") return json((options.linkedNodes ?? []).map(id => ({ id })));
    if (table === "fm_group_task_links") return json([]);
    if (table === "fm_task_questions") {
      if (init.method === "POST") {
        const added = newQuestion.array().parse(body).map(row => ({ ...row, id: crypto.randomUUID(), answer: null, closed_at: null }));
        if (added.some(row => questions.some(q => q.task_id === row.task_id && q.position === row.position))) {
          return Promise.resolve(new Response(null, { status: 409 }));
        }
        questions.push(...added);
        showOpenQuestions();
        return json(added);
      }
      if (init.method === "PATCH") {
        const target = questions.find(q => q.id === filter("id") && q.closed_at === null);
        if (!target) return json([]);
        Object.assign(target, closing.parse(body));
        showOpenQuestions();
        return json([target]);
      }
      if (searchParams.has("fm_tasks.kind")) return json(context?.answers ?? []);
      return json(questions.filter(q => q.task_id === filter("task_id")));
    }
    if (table === "fm_task_kind_weights") {
      return json((options.weights ?? []).filter(row => (!filter("kind") || row.kind === filter("kind"))
        && (!searchParams.has("skip") || row.skip) && (!filter("source") || row.source === filter("source"))));
    }
    if (table === "rpc/fm_save_task_tree" || table === "rpc/fm_edit_task_node") {
      if (options.failPlan === "link_cycle") return Promise.resolve(Response.json({ code: "FML01" }, { status: 400 }));
      const { p_task_id } = z.object({ p_task_id: z.uuid() }).parse(body);
      const task = rows.find(row => row.id === p_task_id);
      if (table === "rpc/fm_edit_task_node") {
        edited.push(body);
        return json(fakeEditNode(task, body));
      }
      rpcBodies.push(body);
      if (options.failPlan === "database") return Promise.resolve(new Response(null, { status: 503 }));
      if (options.failPlan === "network") return Promise.reject(new TypeError("network unavailable"));
      if (task) options.beforePlan?.(task);
      return json(fakeReplaceTree(task, body, options.linkedNodes));
    }
    if (table === "rpc/fm_create_open_task") {
      const { p_task } = z.strictObject({ p_task: z.record(z.string(), z.unknown()) }).parse(body);
      const task = taskWithTree.parse({ ...taskRow(), ...p_task, decompose_failed: true });
      if (options.failFirstAction) return Promise.resolve(new Response(null, { status: 503 }));
      fakeNode(task, task.title);
      project(task);
      rows.push(task);
      return json(task.id);
    }
    if (table === "fm_tasks") {
      if (init.method === "POST") {
        const task = taskWithTree.parse(Object.assign(taskRow(), body));
        rows.push(task);
        return json([task]);
      }
      if (init.method === "PATCH") {
        const task = matches[0];
        if (!task || (filter("updated_at") && task.updated_at !== filter("updated_at"))
          || (filter("status") && task.status !== filter("status"))) return json([]);
        const opening = task.status !== "open" && z.object({ status: z.string().optional() }).parse(body).status === "open";
        if (opening && !task.fm_task_nodes.some(n => n.is_action)) {
          if (options.failFirstAction) return Promise.resolve(new Response(null, { status: 503 }));
          fakeNode(task, z.object({ title: z.string().optional() }).parse(body).title ?? task.title);
        }
        Object.assign(task, body);
        project(task);
        return json([task]);
      }
      if (searchParams.get("select") === "id,planned_at") return json([]);
      if (options.failPlan === "read" && rpcBodies.length > 0) return Promise.resolve(new Response(null, { status: 503 }));
      if (searchParams.get("status") === "eq.done") return json(matches.filter(t => t.status === "done"));
      if (searchParams.get("status") === "in.(open,inbox)") return json(matches.filter(t => t.status === "open" || t.status === "inbox"));
      if (searchParams.get("status") === "neq.done") return json(matches.filter(t => t.status !== "done"));
      return json(matches);
    }
    if (table === "fm_task_nodes") {
      const taskIds = searchParams.get("task_id")?.slice(4, -1).split(",");
      if (!taskIds) return json(rows.flatMap(row => row.fm_task_nodes.filter(n => n.id === filter("id"))));
      const active = rows.flatMap(row => taskIds.includes(row.id) ? row.fm_task_nodes.map(n => ({ archived_at: null, ...n })) : []);
      return json([...active, ...(context?.archived ?? [])]);
    }
    throw new Error("unexpected database request");
  });
  const model = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url, init) => {
    if (!url.startsWith("https://api.sarashina.ai/")) return Promise.resolve(modelResult(options.answer ?? simple));
    embedded.push(typeof init.body === "string" ? JSON.parse(init.body) : null);
    return Promise.resolve(Response.json({ data: [{ embedding: [3, 4, ...Array<number>(1534).fill(0)] }] }));
  });
  vi.stubGlobal("fetch", model);
  const api = new Hono<AppEnv>().use(async (c, next) => {
    c.set("db", db);
    c.set("user", { userId: crypto.randomUUID(), accessToken: "" });
    await next();
  }).route("/v1", tasks).onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    throw error;
  });
  const send = (path: string, method: string, json?: unknown) => api.request(`/v1${path}`, {
    method, ...(json === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) }),
  }, { TIME_ZONE: "Asia/Tokyo", ...scheduler.bindings, ...options.env });
  const modelInput = () => {
    const raw = model.mock.calls.find(([url]) => url.startsWith("https://api.openai.com/"))?.[1].body;
    if (typeof raw !== "string") throw new Error("missing model call");
    const { messages, response_format } = z.object({
      messages: z.tuple([z.object({ content: z.string() }), z.object({ content: z.string() })]),
      response_format: z.object({ json_schema: z.object({ name: z.literal("decompose_task_tree"), strict: z.literal(true), schema: z.unknown() }) }),
    }).parse(JSON.parse(raw));
    return { system: messages[0].content, input: JSON.parse(messages[1].content) as unknown, schema: response_format.json_schema.schema };
  };
  return {
    rows, db, model, modelInput, rpcBodies, edited, requested, queries, searches, embedded, questions, scheduler, send,
    post: (path: string, json?: unknown) => send(path, "POST", json),
    patch: (path: string, json: unknown) => send(path, "PATCH", json),
  };
}
