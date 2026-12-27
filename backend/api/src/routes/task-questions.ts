import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { asksDeadline, deadlineFrom } from "../planning/answer-deadline";
import { saveAnswer } from "../planning/day-answers";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { captureNotes, methodQuestion } from "../memory/memory-notes";
import { oneTask } from "../tasks/task-data";
import { decomposeTaskTree } from "../tasks/task-decomposition";
import { closeQuestion, freeAnswer, QUESTION_LIMITS } from "../tasks/task-questions";

const ids = z.object({ id: z.uuid().toLowerCase(), questionId: z.uuid().toLowerCase() });
const freeText = z.string().trim().min(1).max(QUESTION_LIMITS.answer).regex(/^[^\p{Cc}\p{Cs}]+$/u);
const answer = z.union([
  z.strictObject({ option: z.int().min(0).max(3) }),
  z.strictObject({ text: freeText }),
  z.strictObject({ dismiss: z.literal(true) }),
]);

export const questions = new Hono<AppEnv>()
  .post("/tasks/:id/questions/:questionId/answer", zValidator("param", ids), zValidator("json", answer), async (c) => {
    const db = c.var.db;
    const { id, questionId } = c.req.valid("param");
    const input = c.req.valid("json");
    const task = await oneTask(db, id);
    const question = task.fm_task_questions.find(q => q.id === questionId);
    if (!question) throw new HttpError(404, "question_not_found");
    if ("dismiss" in input) {
      if (!(await closeQuestion(db, questionId, null))) throw new HttpError(409, "question_closed");
      return c.json(await oneTask(db, id));
    }
    if (task.status !== "open") throw new HttpError(409, "task_changed");
    const chosen = "option" in input ? question.options[input.option] : freeAnswer(input.text);
    if (chosen === undefined) throw new HttpError(422, "option" in input ? "invalid_option" : "invalid_answer");
    if (asksDeadline.test(question.question)) {
      const due_at = deadlineFrom(chosen, Date.now(), c.env.TIME_ZONE);
      await saveAnswer(db, "task-" + questionId, {
        id: due_at ? "due-" + String(Date.parse(due_at)) : "undecided", label: chosen,
        effect: {
          task: { id: task.id, updated_at: task.updated_at, due_at },
          question: "option" in input ? { id: questionId, option: input.option } : { id: questionId, answer: chosen },
        },
      }, c.env);
      return c.json(await oneTask(db, id));
    }
    if (!(await closeQuestion(db, questionId, chosen))) throw new HttpError(409, "question_closed");
    if (methodQuestion.test(question.question)) await captureNotes(db, c.env, { source: "answer", ids: [questionId] });
    await decomposeTaskTree(db, c.env, task, { answered: true });
    indexAfterSave(c);
    return c.json(await oneTask(db, id));
  });
