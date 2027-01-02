import { verifyDecision } from "@felsmata/rhythm";
import { assert, expect, vi } from "vitest";
import { z } from "zod";
import { Db } from "../../src/db";
import type { ChatLine } from "../../src/calls/brain/call-brain-provider";
import type { LadderPlan } from "../../src/calls/scheduling/call-rules";
import type { DayPlan } from "../../src/planning/day-plan";
import { app } from "../../src/index";
import { memoryRow, taskOrigin, taskQuestionRow, type MemoryRow, type TaskWithTree } from "../../src/models";
import type { DayInput } from "../../src/planning/day-input";
import { todaysPlan } from "../../src/planning/today";
import { brainEnv, character, human, readAnswer, requestBrain } from "../calls/brain/call-brain-worker";
import { FakeMcpDb, hash } from "../mcp/fake-mcp-db";
import { fakeEditNode, fakeNode, fakeReplaceTree, project } from "../tasks/fake-task-tree";
import { background, env, request, userId } from "../groups/group-request";
import { server } from "./question-api";
import { env as pushEnv, scheduler } from "../calls/scheduling/ring-support";
import { action, consented, goal, modelResult, simple, taskRow, type StoredQuestion } from "../tasks/task-tree-api";

export const monday = "2026-12-14", tuesday = "2026-12-15", wednesday = "2026-12-16";
export const thursday = "2026-12-17", friday = "2026-12-18";
export const at = (date: string, time: string) => `${date}T${time}:00+09:00`;
export const due = at(friday, "17:00");
const usual = {
  version: 1, sleep: { lastNight: 60, debt: 60, regularity: 60, nights: 28 },
  recovery: { hrv: 60, restingHeartRate: 60, days: 30 },
} satisfies DayInput["capacity"];

export function day(date: string, changes: Partial<DayInput> = {}): DayInput {
  return {
    now: at(date, "09:00"), dayStart: at(date, "07:30"), sleep: [], capacity: usual, events: [],
    future: { through: "2026-12-20", calendarChecked: true, busy: [] }, ...changes,
  };
}

export const material = "ゼミの題材は商店街の調査結果";
const intake = {
  tasks: [], events: [], context: [{
    kind: "project", statement: material, basis: "user_said", evidence: "商店街の調査をゼミで扱う",
    weekdays: null, startMinute: null, endMinute: null, place: null, placeName: null, stance: null, load: null,
  }],
};

export const titles = {
  outline: "調査結果から見出しを作る", read: "見出しごとに資料を照合する", draft: "本文の初稿を書く", extra: "補足の事例を付録にまとめる",
  proof: "本文の引用を確認する", figures: "集計表を整える", submit: "最終稿を書き出して提出する",
};
const { outline, read, draft, extra, proof, figures, submit } = titles;
export const report = {
  ...simple, kind: "report", goal: "調査結果を根拠にしたレポートを提出できた",
  brief: { statement: "商店街の調査結果を比較してゼミのレポートにまとめる", deliverable: "集計表付きのレポート", assumptions: [] },
  nodes: [
    goal("sources", "構成と根拠"),
    action("outline", outline, "sources", { minutes: 140, cognitive: 2, splittable: true, after: [] }),
    action("read", read, "sources", { minutes: 130, cognitive: 3, splittable: true, after: ["outline"], needs: ["調査票"], aiAssist: "prep" }),
    goal("writing", "本文と付録"),
    action("draft", draft, "writing", { minutes: 80, cognitive: 3, splittable: true, after: ["read"] }),
    action("extra", extra, "writing", { minutes: 170, cognitive: 3, splittable: true, after: ["draft"], skippable: true, aiAssist: "prep" }),
    goal("finish", "確認と提出"),
    action("proof", proof, "finish", { minutes: 65, cognitive: 2, splittable: true, after: ["draft"] }),
    action("figures", figures, "finish", { minutes: 60, cognitive: 2, splittable: true, after: ["draft"] }),
    action("submit", submit, "finish", { minutes: 55, splittable: true, after: ["proof", "figures"] }),
  ],
};

export function uncheckedPlan(taskId: string, title: string) {
  return { summary: "未検査の時刻", items: [{
    group: "plan", taskId, title, startAt: at(thursday, "23:57"), dueAt: at(friday, "23:57"),
    actionCount: null, kind: null, quantity: null, weight: null, callRule: null, placementRule: null, restMinutes: null,
    oneOff: null, reasonLine: null, category: null, goal: null, notedIndex: null, lasting: false, memory: null,
  }] };
}

const callStart = z.object({
  callId: z.uuid(), callBrainToken: z.string().min(1), shortCallKind: z.string().nullable(),
  variables: z.object({ opening_line: z.string(), verified_plan_summary: z.string() }),
});
const candidate = z.object({
  id: z.uuid().default(() => crypto.randomUUID()), kind: z.enum(["work_style", "project"]),
  statement: z.string(), structured: z.null(), evidence: z.string().nullable(), basis: z.enum(["user_said", "inferred"]),
  confidence: z.int(), observed_at: z.string(),
});
type Item = z.infer<typeof candidate> & { source: "paste" | "mcp"; status: "pending" | "accepted" | "rejected" };
const proposal = z.object({ title: z.string(), due_at: z.string().nullish(), origin: taskOrigin });
const record = z.record(z.string(), z.unknown());
const savedPlan = z.looseObject({
  p_plan_date: z.iso.date(), p_placements: z.looseObject({ task_id: z.uuid(), step_id: z.uuid(), placed_at: z.string() }).array(),
});
const application = z.object({
  p_call_id: z.uuid(), p_item_ids: z.uuid().array(),
  p_plans: z.object({ item_id: z.uuid(), task_id: z.uuid(), planned_at: z.string().nullable(), due_at: z.string().nullable() }).array(),
});
const prepared = z.object({
  kind: z.string(), summary: z.string(), もう知っていること: z.string().array(),
  tasks: z.object({ task: z.string(), title: z.string() }).array(),
  candidates: z.object({ task: z.string(), candidateId: z.uuid(), kind: z.string() }).array(),
});
type Reply = (input: z.infer<typeof prepared>) => Response;

function matches(filter: string | null, value: string) {
  if (!filter) return true;
  if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(value);
  return filter.startsWith("neq.") ? filter !== "neq." + value : filter === "eq." + value;
}

function classify(body: unknown) {
  const { state, questions } = z.object({
    state: z.object({ method: z.boolean() }), questions: z.object({ memory_shape: z.object({ criteria: record }) }),
  }).parse(body);
  const choice = state.method ? "way" : "fact";
  const probabilities = Object.fromEntries(Object.keys(questions.memory_shape.criteria).map(key => [key, Number(key === choice)]));
  return Response.json({ model: "jev-1.13.0", answers: { memory_shape: { type: "choice", choice, confidence: 1, probabilities } } });
}

export async function week() {
  const { db, profile, tasks, grants, reviews } = server();
  tasks.length = 0;
  Object.assign(profile, consented, { onboarded_at: consented.ai_consent_at, ring_for_calls: true, morning_call_auto: false });
  const grant = crypto.randomUUID();
  grants.push({ id: grant });
  const mcpDb = new FakeMcpDb();
  const token = "fma_" + "w".repeat(43);
  mcpDb.grants.set(grant, { id: grant, userId, clientId: "week", scope: "schedule context", revoked: false });
  mcpDb.tokens.set(hash(token), { grantId: grant, kind: "access", expiresAt: Date.parse(due), used: false });
  const { bindings, objects } = await brainEnv();
  const alarms = scheduler(await pushEnv("WEEK"));
  Object.assign(bindings, env, {
    CALL_SCHEDULER: { idFromName: (name: string) => name, get: (id: string) => id === userId ? alarms.object : undefined },
    SARASHINA_API_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture", TYPESAFE_API_KEY: "fixture",
  });
  const items: Item[] = [];
  const memories: MemoryRow[] = [];
  const questions: StoredQuestion[] = [];
  const sessions: { id: string; node_id: string; step_id: string | null; started_at: string }[] = [];
  const indexed = new Set<string>();
  let lastTreeInput: unknown;
  const decomposition = () => z.object({
    title: z.string(), answers: z.object({ answer: z.string() }).array(),
    context: z.object({ memories: z.object({ body: z.string() }).array() }),
  }).parse(lastTreeInput);
  const models = new Map<string, object>([["ingestion", intake]]);
  const prompts: z.infer<typeof prepared>[] = [];
  const replies: Reply[] = [];
  const sent: { host: string; body: string; at: number; push: string | null; unconfirmed: boolean }[] = [];
  const saved: z.infer<typeof savedPlan>[] = [];
  const fallback = db.getMockImplementation();
  assert(fallback);
  db.mockImplementation((url, init) => {
    const { hostname: host, searchParams: query } = url;
    const raw = typeof init.body === "string" ? init.body : "";
    const parsed: unknown = JSON.parse(raw || "{}");
    const body = Array.isArray(parsed) ? {} : record.parse(parsed);
    if (url.origin !== env.SUPABASE_URL) {
      const unconfirmed = items.some(i => i.status !== "accepted" && raw.includes(i.statement))
        || tasks.some(t => t.status === "inbox" && (raw.includes(t.id) || raw.replaceAll('\\"', '"').includes(JSON.stringify(t.title))));
      sent.push({ host, body: raw, at: Date.now(), push: new Headers(init.headers).get("apns-push-type"), unconfirmed });
      if (host === "api.push.apple.com") return new Response(null, { status: 200 });
      if (host === "api.typesafe.ai") return classify(body);
      if (host === "api.sarashina.ai") return Response.json({ data: [{ embedding: [1, ...Array<number>(1535).fill(0)] }] });
      if (host === "api.openai.com") {
        const messages = z.array(z.object({ content: z.string().nullable() })).parse(body.messages);
        if (body.stream === true) {
          const prompt = prepared.parse(JSON.parse(messages[1]?.content ?? "null"));
          prompts.push(prompt);
          const respond = replies.shift();
          assert(respond, "想定外の通話モデル要求");
          return respond(prompt);
        }
        const { json_schema } = z.object({ json_schema: z.object({ name: z.string() }) }).parse(body.response_format);
        if (json_schema.name === "decompose_task_tree") lastTreeInput = JSON.parse(messages[1]?.content ?? "null");
        const answer = models.get(json_schema.name);
        assert(answer, json_schema.name);
        return modelResult(answer);
      }
      if (host === "api.elevenlabs.io") return fallback(url, init);
      throw new Error("想定外の送信先 " + host);
    }
    const resource = url.pathname.replace("/rest/v1/", "");
    const now = new Date().toISOString();
    const wanted = (row: { id: string }) => matches(query.get("id"), row.id);
    switch (resource) {
      case "rpc/fm_mcp_auth": return Response.json(mcpDb.rpc("fm_mcp_auth", body));
      case "rpc/fm_mcp_proposal_context": return Response.json({ ...consented, titles: [], cached: [] });
      case "rpc/fm_mcp_propose_tasks":
        return Response.json(proposal.nullable().array().parse(body.p_candidates).map(input => {
          if (!input) return { status: "invalid" };
          const task = taskRow({ ...input, source: "mcp", status: "inbox", created_at: now, updated_at: now, planned_at: null });
          tasks.push(task);
          return { status: "created", id: task.id };
        }));
      case "rpc/fm_mcp_intake_memories": return Response.json({ memories, schedules: [] });
      case "rpc/fm_mcp_share_context":
        return Response.json(candidate.nullable().array().parse(body.p_items).map(row => {
          if (!row) return { status: "invalid" };
          items.push({ ...row, source: "mcp", status: "pending" });
          return { status: "created" };
        }));
      case "rpc/fm_save_ingestion": {
        const source = z.literal("paste").parse(body.p_source);
        for (const row of candidate.array().parse(body.p_items)) items.push({ ...row, source, status: "pending" });
        return Response.json(true);
      }
      case "fm_context_items":
        return Response.json(items.filter(i => wanted(i) && matches(query.get("status"), i.status) && matches(query.get("kind"), i.kind))
          .map(i => ({ ...i, source_label: null, expires_at: null })));
      case "rpc/fm_reply_context": {
        const item = items.find(i => i.id === body.p_id);
        assert(item);
        item.status = body.p_accept ? "accepted" : "rejected";
        if (body.p_accept) memories.push(memoryRow.parse({
          id: crypto.randomUUID(), kind: "long", body: item.statement, source: item.source,
          context_kind: item.kind === "project" ? "fact" : "way", context: null,
          basis: item.basis === "user_said" ? "said" : "inferred", confidence: item.confidence,
          created_at: now, confirmed_at: now, observed_at: item.observed_at, expires_at: null,
        }));
        return Response.json({ ...item, source_label: null, expires_at: null });
      }
      case "fm_memories":
        return Response.json(memories.filter(m => matches(query.get("kind"), m.kind)
          && matches(query.get("context_kind"), m.context_kind ?? "") && (!query.get("or")?.includes("eq.fact") || m.context_kind === "fact")));
      case "rpc/fm_claim_embedding": {
        const task = tasks.find(t => !indexed.has(t.id) && t.status === "open" && (!body.p_task_id || t.id === body.p_task_id));
        const memory = !body.p_task_id && memories.find(m => !indexed.has(m.id));
        const base = { ...consented, display_name: "" };
        if (task) return Response.json({ ...base, ticket: task.id, kind: "task", task_status: task.status, title: task.title, goal: task.goal });
        return Response.json(memory ? { ...base, ticket: memory.id, kind: "memory", body: memory.body, context_kind: memory.context_kind,
          confirmed_at: memory.confirmed_at, superseded_by: null, superseded_at: null } : null);
      }
      case "rpc/fm_finish_embedding":
        if (body.p_embedding) indexed.add(z.uuid().parse(body.p_ticket));
        return Response.json(true);
      case "rpc/fm_claim_memory_rank": return Response.json(null);
      case "rpc/fm_related_task_memories":
        return Response.json(z.uuid().array().parse(body.p_task_ids).some(id => indexed.has(id)) ? memories.filter(m => indexed.has(m.id)) : []);
      case "fm_tasks": {
        const rows = tasks.filter(t => wanted(t) && matches(query.get("status"), t.status) && matches(query.get("updated_at"), t.updated_at));
        if (query.get("select") === "id,planned_at") return Response.json(rows.filter(t => t.planned_at));
        if (init.method === "PATCH") for (const task of rows) {
          if (task.status === "inbox" && body.status === "open") fakeNode(task, task.title);
          Object.assign(task, body);
          project(task);
        }
        const fields = query.get("select")?.match(/fm_task_nodes\(([^)]+)\)/u)?.[1]?.split(",");
        if (!fields) return Response.json(rows);
        return Response.json(rows.map(row => ({ ...row, fm_task_nodes: row.fm_task_nodes.map(node =>
          Object.fromEntries(Object.entries(node).filter(([name]) => fields.includes(name)))) })));
      }
      case "fm_task_nodes": return Response.json(tasks.flatMap(t => t.fm_task_nodes.filter(wanted)));
      case "fm_task_questions": {
        const added = taskQuestionRow.extend({ task_id: z.uuid(), id: z.uuid().default(() => crypto.randomUUID()) });
        if (init.method === "POST") {
          for (const row of added.array().parse(parsed)) questions.push({ ...row, answer: null, closed_at: null });
        }
        const rows = questions.filter(q => wanted(q) && matches(query.get("task_id"), q.task_id));
        if (init.method === "PATCH") for (const row of rows) Object.assign(row, body);
        for (const task of tasks) task.fm_task_questions = questions.filter(q => q.task_id === task.id && !q.closed_at);
        return Response.json(rows);
      }
      case "rpc/fm_save_task_tree": return Response.json(fakeReplaceTree(tasks.find(t => t.id === body.p_task_id), body));
      case "rpc/fm_edit_task_node": return Response.json(fakeEditNode(tasks.find(t => t.id === body.p_task_id), body));
      case "rpc/fm_upsert_focus_session": {
        const task = tasks.find(t => t.id === body.p_task_id);
        const action = task?.fm_task_nodes.find(n => n.id === body.p_step_id && n.is_action);
        if (!action) return Response.json([]);
        const session = { id: crypto.randomUUID(), node_id: action.id, step_id: null, started_at: z.string().parse(body.p_started_at) };
        sessions.push(session);
        return Response.json([session]);
      }
      case "fm_focus_sessions": return Response.json(sessions);
      case "rpc/fm_record_day_decision":
        saved.push(savedPlan.parse(body));
        return new Response(null, { status: 204 });
      case "fm_placements": {
        const plan = saved.filter(p => matches(query.get("plan_date"), p.p_plan_date)).at(-1);
        return Response.json(plan?.p_placements.map(({ task_id, step_id }) => {
          const step = tasks.find(t => t.id === task_id)?.fm_task_steps.find(s => s.id === step_id);
          return { task_id, step_id, done_at: step?.done_at ?? null, outcome: step?.done_at ? "done" : "pending",
            step: step ? { title: step.title } : null };
        }) ?? []);
      }
      case "fm_calls":
        return fallback(url, init.method === "POST" ? { ...init, body: JSON.stringify({ ...body, started_at: now }) } : init);
      case "fm_call_items":
        if (query.get("accepted") === "not.is.null") {
          return Response.json(reviews.filter(r => matches(query.get("call_id"), r.call_id) && r.accepted !== null));
        }
        return fallback(url, init);
      case "rpc/fm_apply_call_review": {
        const { p_call_id, p_item_ids, p_plans } = application.parse(body);
        const rows = reviews.filter(r => r.call_id === p_call_id);
        if (p_item_ids.some(id => !rows.some(r => r.id === id))) return Response.json(null);
        for (const row of rows) row.accepted = p_item_ids.includes(row.id);
        for (const plan of p_plans) {
          const task = tasks.find(t => t.id === plan.task_id);
          if (!task || !p_item_ids.includes(plan.item_id)) continue;
          if (plan.planned_at) task.planned_at = plan.planned_at;
          if (plan.due_at) task.due_at = plan.due_at;
          project(task);
        }
        return Response.json(p_item_ids.length);
      }
      default: return fallback(url, init);
    }
  });

  const reader = new Db(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
  async function send(method: string, path: string, body?: object, status = 200) {
    const work = background();
    const res = await request(method, "/v1" + path, body, { bindings, ctx: work.ctx });
    await work.finish();
    expect(res.status, method + " " + path).toBe(status);
    return res;
  }
  async function mcp(name: string, args: object) {
    const work = background();
    const res = await app.request("/mcp", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }, bindings, work.ctx);
    await work.finish();
    expect(res.status).toBe(200);
    return z.object({ result: z.object({ isError: z.literal(false), structuredContent: z.object({
      results: z.object({ status: z.string(), id: z.uuid().optional() }).array(),
    }) }) }).parse(await res.json()).result.structuredContent.results;
  }
  async function plan(input: DayInput) {
    vi.setSystemTime(input.now);
    return (await send("POST", "/plan/today", input)).json<DayPlan>();
  }
  async function startCall(input: DayInput, args: object) {
    const response = await send("POST", "/calls", { ...input, ...args, supportsCallBrain: true }, 201);
    return callStart.parse(await response.json());
  }
  const task = async (id: string) => (await send("GET", "/tasks/" + id)).json<TaskWithTree>();
  async function complete(plan: DayPlan, title: string) {
    const last = plan.decision.blocks.find(b => b.title === title && !b.part.more);
    assert(last, title);
    await advance(last.end);
    const result = await send("PATCH", "/nodes/" + last.actionId, { done: true });
    const updated = await result.json<TaskWithTree>();
    expect(updated.fm_task_nodes.find(n => n.id === last.actionId)?.done_at).toBe(new Date(last.end).toISOString());
  }
  async function projection(input: DayInput) {
    const today = await todaysPlan(reader, bindings, userId, input, "call");
    assert(today.callProjection);
    expect(verifyDecision(today.callProjection.engine, today.callProjection)).toEqual([]);
    return today.callProjection;
  }
  function conversation(callToken: string, opening: string) {
    const lines: ChatLine[] = [character(opening)];
    async function say(text: string, ...answers: Reply[]) {
      lines.push(human(text));
      replies.push(...answers);
      const answer = await readAnswer(await requestBrain(bindings, lines, callToken));
      lines.push(character(answer.text));
      return answer;
    }
    const transcript = () => lines.map(line => (line.role === "user" ? "本人: " : "キャラクター: ") + line.content).join("\n");
    return { say, transcript };
  }
  async function advance(until: number) {
    expect(until).toBeGreaterThanOrEqual(Date.now());
    let next = alarms.alarmAt();
    while (next !== null && next <= until) {
      expect(next).toBeGreaterThan(Date.now());
      vi.setSystemTime(next);
      await alarms.object.alarm();
      next = alarms.alarmAt();
    }
    vi.setSystemTime(until);
  }
  async function sync(input: DayPlan, deviceId: string, excluding: string[] = []) {
    const { blocks, milestones, outlooks } = input.decision;
    const ids = new Set(blocks.map(b => b.taskId));
    const open = await Promise.all([...ids].map(task));
    const pending = open.flatMap(t => t.fm_task_nodes.filter(n => n.is_action && !n.done_at && !excluding.includes(n.id)));
    const starts = new Map<string, LadderPlan["blocks"][number]>();
    const minutes = new Map<string, number>();
    for (const block of blocks) {
      const { taskId, actionId, start, end, agreed } = block;
      const node = pending.find(n => n.id === actionId && n.task_id === taskId);
      if (!node) continue;
      minutes.set(taskId, (minutes.get(taskId) ?? 0) + (end - start) / 60_000);
      if (starts.has(actionId)) continue;
      const goal = milestones.find(m => m.taskId === taskId && m.goalId === node.parent_id);
      starts.set(actionId, { taskId, actionId, start, agreed, mustToday: block.reasons.some(r => r.kind === "must_today"),
        milestone: goal && { latestDay: goal.latestDay, slackDays: goal.slackDays } });
    }
    const plan: LadderPlan = {
      date: input.date, blocks: [...starts.values()],
      outlooks: outlooks.map(({ taskId, dueAt, outlook }) => ({ taskId, dueAt, outlook, todayMinutes: minutes.get(taskId) ?? 0 })),
    };
    const result = await send("PUT", "/calls/schedule", {
      timeZone: "Asia/Tokyo", morningMinutes: null, eveningMinutes: null, bedtimeMinutes: 1440, busy: [], checkinAfter: [],
      ladder: { intensity: "normal", beforeEventDeviceId: deviceId, plan },
    });
    const { calls } = z.object({ calls: z.object({ at: z.string(), kind: z.string() }).array() }).parse(await result.json());
    return calls.filter(c => c.kind === "nudge").map(c => Date.parse(c.at));
  }
  return { send, startCall, mcp, plan, task, complete, projection, reader, models, decomposition, sent, saved, conversation, prompts, objects, sync, advance };
}
