import { expect } from "vitest";
import { z } from "zod";
import type { DayPlan } from "../src/day-plan";
import type { Question } from "../src/day-questions";
import { fakeDb, request, userId } from "./group-request";
import { fakeNode } from "./fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "./task-tree-api";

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
  const profile = { ...studentDay("09:00", "usual").profile, user_id: userId };
  const memories: object[] = [];
  const grants: object[] = [];
  const answers: { question_id: string; option_hash: string }[] = [];
  const effects: object[] = [];
  const db = fakeDb().mockImplementation((url, init) => {
    if (url.hostname === "api.elevenlabs.io") return Response.json({ token: "" });
    switch (url.pathname.replace("/rest/v1/", "")) {
      case "fm_calls": return Response.json(init.method === "GET" ? [] : [{
        id: crypto.randomUUID(), kind: "manual", started_at: day.now, conversation_id: null, ended_at: null, summary: "",
      }]);
      case "fm_profiles": return Response.json([profile]);
      case "fm_tasks": return Response.json(url.searchParams.get("select") === "planned_at" ? tasks.filter(t => t.planned_at) : tasks);
      case "fm_mcp_grants": return Response.json(grants);
      case "fm_memories": return Response.json(memories);
      case "fm_context_items": return Response.json(items);
      case "fm_day_answers": return Response.json(answers);
      case "rpc/fm_answer_day_question": {
        const { p_id, p_hash, p_effect } = rpc.parse(JSON.parse(z.string().parse(init.body)));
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
      default: return Response.json([]);
    }
  });
  return { db, answers, effects, task, tasks, node, profile, grants };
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
