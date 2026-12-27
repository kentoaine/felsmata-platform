import { z } from "zod";
import { sha256Hex } from "../hash";

const taskChange = z.strictObject({
  id: z.uuid(), updated_at: z.string(),
  due_at: z.iso.datetime({ offset: true }).optional(),
  planned_at: z.null().optional(),
  quantity: z.int().positive().optional(),
  nodes: z.strictObject({
    id: z.uuid(), minutes: z.int().positive().optional(), position: z.int().nonnegative().optional(),
    prep_requested: z.literal(true).optional(),
  }).array().optional(),
});

const effect = z.strictObject({
  context: z.strictObject({ id: z.uuid(), accept: z.boolean() }).optional(),
  task: taskChange.optional(),
  question: z.strictObject({ id: z.uuid(), option: z.int().nonnegative().optional(), answer: z.string().optional() }).optional(),
});

export const answerRecord = z.strictObject({
  id: z.string(), hash: z.hash("sha256"), effect,
});
export type TaskChange = z.infer<typeof taskChange>;
export type AnswerEffect = z.infer<typeof effect>;

export function optionHash(id: string, optionId: string) {
  return sha256Hex(id + "/" + optionId);
}

export async function recordFor(id: string, choice: { id: string; effect: AnswerEffect }) {
  return { id, hash: await optionHash(id, choice.id), effect: choice.effect };
}
