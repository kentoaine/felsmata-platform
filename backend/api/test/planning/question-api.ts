import { expect } from "vitest";
import { z } from "zod";
import { answerRecord } from "../../src/planning/answer-record";
import { callItemRow, type CallItemRow } from "../../src/models";
import type { DayPlan } from "../../src/planning/day-plan";
import type { Question } from "../../src/planning/day-questions";
import { fakeDb, request, userId } from "../groups/group-request";
import { fakeNode } from "../tasks/fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";
import { planHistory } from "./plan-history";

export const day = { now: instant("09:00"), events: [], sleep: [], rest: "usual", dayStart: instant("07:30") };
export const context = (kind: string, structured: object) => ({
  id: crypto.randomUUID(), kind, structured, status: "pending", statement: "用事", basis: "inferred", evidence: null,
  source: "paste", source_label: null, expires_at: null,
});

const rpc = z.object({ p_id: z.string(), p_hash: z.string(), p_effect: z.record(z.string(), z.unknown()) });
const change = z.object({
  id: z.uuid(), updated_at: z.string(), due_at: z.string().optional(), quantity: z.number().optional(),
  planned_at: z.null().optional(),
  nodes: z.object({ id: z.uuid(), position: z.number().optional(), minutes: z.number().optional(), prep_requested: z.boolean().optional() }).array().optional(),
});

const reply = z.object({ id: z.string(), accept: z.boolean() });

export function server(items: ReturnType<typeof context>[] = []) {
  const task = taskRow({ title: "原稿", load: "light", due_at: instant("21:00") });
  const node = fakeNode(task, "下書き", { minutes: 20, minutes_source: "stated", splittable: false });
  const tasks = [task];
  const history = planHistory(tasks);
  const profile = { ...studentDay("09:00", "usual").profile, user_id: userId };
  const memories: object[] = [];
  const grants: object[] = [];
  const answers: { question_id: string; option_hash: string }[] = [];
  const effects: object[] = [];
  const reviews: CallItemRow[] = [];
  const calls: Record<string, unknown>[] = [];
  function reflect(p_id: string, p_hash: string, p_effect: Record<string, unknown>) {
    const previous = answers.find(a => a.question_id === p_id);
    if (previous) return Response.json(previous.option_hash === p_hash ? "replayed" : "conflict");
    effects.push(p_effect);
    if (p_effect.context) {
      const { id, accept } = reply.parse(p_effect.context);
      const item = items.find(i => i.id === id);
      if (!item) throw new Error("対象の文脈がない");
      item.status = accept ? "accepted" : "rejected";
      if (accept && item.kind === "preference" && "context" in item.structured) {
        memories.push({ context_kind: "time", context: item.structured.context, created_at: day.now });
      }
    }
    if (p_effect.task) {
      const { id, updated_at, nodes, ...fields } = change.parse(p_effect.task);
      const saved = tasks.find(t => t.id === id && t.updated_at === updated_at);
      if (!saved) return Response.json("conflict");
      Object.assign(saved, fields);
      for (const patch of nodes ?? []) {
        const original = saved.fm_task_nodes.find(n => n.id === patch.id);
        if (!original) throw new Error("対象の節がない");
        Object.assign(original, patch, patch.minutes ? { minutes_source: "table" } : {});
      }
      if (p_effect.question) {
        const closed = z.object({ id: z.uuid() }).parse(p_effect.question);
        saved.fm_task_questions = saved.fm_task_questions.filter(q => q.id !== closed.id);
      }
    }
    answers.push({ question_id: p_id, option_hash: p_hash });
    return Response.json("applied");
  }
  const db = fakeDb().mockImplementation((url, init) => {
    if (url.hostname === "api.elevenlabs.io") return Response.json({ token: "" });
    switch (url.pathname.replace("/rest/v1/", "")) {
      case "fm_calls": {
        const id = url.searchParams.get("id")?.slice(3);
        if (init.method === "POST") {
          const call = { id: crypto.randomUUID(), started_at: day.now, conversation_id: null, ended_at: null, summary: "",
            ...z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().parse(init.body))) };
          calls.push(call);
          return Response.json([call]);
        }
        const call = calls.find(c => c.id === id);
        if (call && init.method === "PATCH") Object.assign(call, JSON.parse(z.string().parse(init.body)));
        return Response.json(call ? [call] : []);
      }
      case "fm_call_items": {
        const id = url.searchParams.get("call_id")?.slice(3);
        if (init.method === "POST") {
          const rows = callItemRow.omit({ id: true, accepted: true }).array().parse(JSON.parse(z.string().parse(init.body)))
            .map(row => ({ ...row, id: crypto.randomUUID(), accepted: null }));
          reviews.push(...rows);
          return Response.json(rows);
        }
        return Response.json(reviews.filter(r => r.call_id === id && (!url.searchParams.has("accepted") || r.accepted === null)));
      }
      case "rpc/fm_apply_call_review": {
        const { p_item_ids } = z.object({ p_item_ids: z.uuid().array() }).parse(JSON.parse(z.string().parse(init.body)));
        for (const row of reviews) {
          if (row.accepted !== null) continue;
          row.accepted = p_item_ids.includes(row.id);
          if (!row.accepted) continue;
          const { id, hash, effect } = answerRecord.parse(row.detail.dayAnswer);
          reflect(id, hash, effect);
        }
        return Response.json(p_item_ids.length);
      }
      case "fm_profiles": return Response.json([profile]);
      case "fm_tasks":
        if (url.searchParams.get("select")?.includes("fm_day_outlooks(")) return Response.json(history.rows());
        return Response.json(url.searchParams.get("select") === "planned_at" ? tasks.filter(t => t.planned_at) : tasks);
      case "fm_placements": return Response.json(history.placements);
      case "fm_day_assignments": return Response.json(history.assignments);
      case "fm_action_history": return Response.json(history.samples);
      case "rpc/fm_record_day_decision": return history.save(JSON.parse(z.string().parse(init.body)));
      case "fm_mcp_grants": return Response.json(grants);
      case "fm_memories": return Response.json(memories);
      case "fm_context_items": return Response.json(items);
      case "fm_day_answers": return Response.json(answers);
      case "rpc/fm_answer_day_question": {
        const body: unknown = JSON.parse(z.string().parse(init.body));
        if (z.object({ p_progress_answer: z.string() }).safeParse(body).success) return history.respond(body);
        const { p_id, p_hash, p_effect } = rpc.parse(body);
        return reflect(p_id, p_hash, p_effect);
      }
      default: return Response.json([]);
    }
  });
  return { db, answers, effects, task, tasks, node, profile, grants, reviews, calls, history };
}

export async function readPlan(input: object = day) {
  const res = await request("POST", "/v1/plan/today", input);
  expect(res.status).toBe(200);
  const plan: DayPlan = await res.json();
  expect(plan).not.toHaveProperty("selection");
  return plan;
}

export async function question(input: object = day) {
  const q = (await readPlan(input)).decision.question;
  if (!q) throw new Error("質問が選ばれなかった");
  return q;
}

export function answer(q: Question, optionId: string, input: object = day, bindings?: object) {
  return request("POST", "/v1/questions/" + q.id + "/answer", { optionId, day: input }, { bindings });
}
