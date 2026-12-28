import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { syncTaskContact } from "../calls/scheduling/task-contact";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { syncAgreedStarts } from "../planning/agreed-starts";
import { replayTime, saveAnswer } from "../planning/day-answers";
import { dayInput } from "../planning/day-input";
import { recordPlacements } from "../planning/placements";
import { planChange } from "../planning/question-text";
import { assembleDay, loadDay, syncContact, todaysPlan } from "../planning/today";

const answer = z.strictObject({ optionId: z.string().min(1).max(120), day: dayInput });

export const plan = new Hono<AppEnv>()
  .post("/plan/today", zValidator("json", dayInput), async (c) => {
    const input = c.req.valid("json");
    const today = await todaysPlan(c.var.db, c.env, c.var.user.userId, input);
    await recordPlacements(c.var.db, today, input.now);
    return c.json(today.plan);
  })
  .post("/questions/:id/answer", zValidator("json", answer), async c => {
    const { day, optionId } = c.req.valid("json");
    const { db, user } = c.var;
    const id = c.req.param("id");
    const checkedAt = Date.now();
    const input = await loadDay(db, c.env, user.userId, day);
    if (!input.questions) throw new HttpError(502, "database_error");
    const prior = input.questions.answered.get(id);
    if (prior) {
      const structured = await replayTime(db, id, optionId, prior);
      const today = await assembleDay(input, structured);
      if (today.selection?.progress || today.selection?.question.topic === "shortage") await recordPlacements(db, today, day.now);
      await syncContact(c.env, user.userId, today, checkedAt);
      return c.json({ plan: today.plan, changed: "回答は反映済み。", structured });
    }
    if (id.startsWith("progress-") || id.startsWith("shortage-")) input.questions.answering = id;
    const before = await assembleDay(input);
    const selected = before.selection;
    const choice = selected?.question.id === id && selected.choices.find(item => item.id === optionId);
    if (!choice) throw new HttpError(409, "question_changed");
    const result = await saveAnswer(db, id, choice, c.env);
    const structured = choice.time && "structured" in choice.time ? choice.time.structured : undefined;
    const appliedAt = Date.now();
    const after = await assembleDay(await loadDay(db, c.env, user.userId, day), structured);
    await syncContact(c.env, user.userId, after, appliedAt);
    if (result === "applied" || after.selection?.progress || after.selection?.question.topic === "shortage") {
      await recordPlacements(db, after, day.now);
    }
    if (result === "applied") {
      const completed = choice.progress?.answer === "done" && selected.question.taskId;
      if (completed) await syncTaskContact(db, c.env, user.userId, { checkedAt: appliedAt, tasks: after.tasks });
      if (choice.effect.task?.planned_at === null || (completed && input.tasks.some(t => t.id === completed && t.planned_at))) {
        await syncAgreedStarts(db, c.env, user.userId);
      }
      if (choice.time && "preference" in choice.time) indexAfterSave(c);
    }
    const changed = choice.progress?.answer === "done" ? "この一歩を完了にしました。"
      : choice.progress?.answer === "breakdown" ? "分け直す候補にしました。"
      : planChange(before.plan.decision, after.plan.decision, input).outcome;
    return c.json({ plan: after.plan, changed, structured });
  });
