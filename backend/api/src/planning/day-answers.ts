import { z } from "zod";
import { type answerRecord, optionHash, recordFor } from "./answer-record";
import { contextByIds, listContext } from "../memory/context-items";
import type { Choice, QuestionState } from "./day-questions";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { captureNotes } from "../memory/memory-notes";
import type { LocalTime } from "./time-questions";
import { loadPlanHistory } from "./progress-history";

const receipt = z.object({ question_id: z.string(), option_hash: z.string() });

export async function loadQuestions(db: Db, now: string, date: string): Promise<QuestionState> {
  const [{ pending }, answers, grants, history] = await Promise.all([
    listContext(db, now, "pending"),
    db.selectAll("fm_day_answers", "select=question_id,option_hash&order=question_id.asc", receipt),
    db.select("fm_mcp_grants", "select=id&scope=eq.schedule%20context&revoked_at=is.null&limit=1", z.object({ id: z.uuid() }))
      .catch(() => []),
    loadPlanHistory(db, date, Date.parse(now)).catch(() => undefined),
  ]);
  const answered = new Map(answers.map(row => [row.question_id, row.option_hash]));
  for (const q of history?.progress.asked ?? []) if (q.option_hash) answered.set(q.question_id, q.option_hash);
  return { pending, preparationGrant: grants.length > 0, answered, ...history };
}

export async function saveAnswer(db: Db, id: string, choice: Choice, env: Env) {
  if (choice.progress) {
    const result = await db.rpc("fm_answer_day_question", {
      p_id: id, p_hash: await optionHash(id, choice.id), p_progress_answer: choice.progress.answer, p_plan_date: choice.progress.date,
    }, z.enum(["applied", "replayed", "conflict"]));
    if (result === "conflict") throw new HttpError(409, "question_changed");
    return result;
  }
  const result = await saveRecord(db, await recordFor(id, choice));
  if (result === "applied" && choice.id.startsWith("first-") && choice.effect.question) {
    await captureNotes(db, env, { source: "answer", ids: [choice.effect.question.id] });
  }
  return result;
}

export async function saveRecord(db: Db, { id, hash, effect }: z.infer<typeof answerRecord>) {
  const result = await db.rpc("fm_answer_day_question", {
    p_id: id, p_hash: hash, p_effect: effect,
  }, z.enum(["applied", "replayed", "conflict"]));
  if (result === "conflict") throw new HttpError(409, "question_changed");
  return result;
}

export async function replayTime(db: Db, id: string, optionId: string, hash: string): Promise<LocalTime | undefined> {
  if (await optionHash(id, optionId) !== hash) throw new HttpError(409, "question_changed");
  if (id.startsWith("evening-")) {
    const range = /^busy-(\d+)-(\d+)$/u.exec(optionId);
    if (range) return { start: new Date(Number(range[1])).toISOString(), end: new Date(Number(range[2])).toISOString() };
  }
  if (id.startsWith("context-") && optionId === "accept") {
    const [item] = await contextByIds(db, [id.slice("context-".length)]);
    if (item?.status === "accepted" && (item.kind === "routine" || item.kind === "commitment")) return item.structured ?? undefined;
  }
}
