import { z } from "zod";
import type { TaskWithTree } from "../../src/models";
import type { PreviousOutlook } from "../../src/planning/progress-history";

const offer = z.object({
  id: z.string(), task_id: z.uuid(), topic: z.enum(["progress", "shortage"]),
  action_id: z.uuid().optional(), criterion: z.enum(["a", "b"]).optional(), asked_state: z.string().optional(),
});
const record = z.object({
  p_plan_date: z.string(), p_question: offer.optional(),
  p_outlooks: z.object({ task_id: z.uuid(), outlook: z.enum(["ok", "tight", "short", "overdue", "unknown"]) }).array(),
});
const reply = z.object({
  p_id: z.string(), p_plan_date: z.string(), p_progress_answer: z.string(), p_hash: z.string(),
});

export function planHistory(tasks: TaskWithTree[]) {
  const previous = new Map<string, PreviousOutlook & { plan_date?: string }>();
  const asked: (z.infer<typeof offer> & {
    plan_date: string; question_id: string; answer: string | null; answered_at: string | null; option_hash: string | null;
  })[] = [];
  const placements: object[] = [];
  const assignments: object[] = [];
  const samples: object[] = [];
  const rows = () => tasks.map(task => {
    const outlook = previous.get(task.id);
    return {
      id: task.id, fm_day_outlooks: outlook ? [{ plan_date: "2026-12-06", ...outlook, offered_question: outlook.offered_question ?? null }] : [],
      fm_progress_questions: asked.filter(q => q.task_id === task.id).map(q => {
        const step = task.fm_task_nodes.find(n => n.id === q.action_id);
        return { ...q, fm_task_nodes: step ? { title: step.title, done_at: step.done_at, archived_at: null } : null };
      }),
    };
  });
  function save(body: unknown) {
    const { p_plan_date, p_question: q, p_outlooks } = record.parse(body);
    for (const { task_id, outlook } of p_outlooks) previous.set(task_id, {
      plan_date: p_plan_date, outlook, offered_question: q?.topic === "shortage" && q.task_id === task_id ? q.id : previous.get(task_id)?.offered_question,
    });
    if (!q) return new Response(null, { status: 204 });
    if (q.topic === "shortage") return Response.json(true);
    if (asked.some(row => row.plan_date === p_plan_date)) return Response.json(false);
    asked.push({ ...q, plan_date: p_plan_date, question_id: q.id, answer: null, answered_at: null, option_hash: null });
    return Response.json(true);
  }
  function respond(body: unknown) {
    const { p_id, p_plan_date, p_progress_answer, p_hash } = reply.parse(body);
    const q = asked.find(row => row.id === p_id && row.plan_date === p_plan_date);
    const node = tasks.find(t => t.id === q?.task_id)?.fm_task_nodes.find(n => n.id === q?.action_id);
    if (!q || !node) return Response.json("conflict");
    if (q.answer) return Response.json(q.option_hash === p_hash ? "replayed" : "conflict");
    q.option_hash = p_hash;
    q.answer = p_progress_answer;
    q.answered_at = p_plan_date + "T09:02:00+09:00";
    if (q.answer === "done") node.done_at = q.answered_at;
    return Response.json("applied");
  }
  return { asked, previous, placements, assignments, samples, rows, save, respond };
}
