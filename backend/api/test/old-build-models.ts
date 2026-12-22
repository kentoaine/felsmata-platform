import { z } from "zod";

const date = z.iso.datetime({ offset: true });
export const oldTask = z.object({
  id: z.uuid(), category_id: z.uuid().nullish(), title: z.string(), goal: z.string(), due_at: date.nullish(),
  planned_at: date.nullish(), load: z.string(), status: z.string(), source: z.string(), created_at: date,
  completed_at: date.nullish(), decompose_failed: z.boolean().nullish(), kind: z.string().nullish(),
  quantity: z.int().nullish(), minutes: z.int().nullish(), estimate_minutes: z.int().nullish(), estimate_source: z.string().nullish(),
  fm_task_steps: z.object({
    id: z.uuid(), task_id: z.uuid(), title: z.string(), minutes: z.int().min(1).max(25),
    position: z.int(), done_at: date.nullish(), phase_id: z.uuid().nullish(),
  }).array(),
  fm_task_phases: z.object({
    id: z.uuid(), task_id: z.uuid(), phase_key: z.string(), title: z.string(), todo: z.string(),
    minutes: z.int(), base_minutes: z.int(), load: z.string(), position: z.int(), skipped: z.boolean(),
  }).array(),
});

export const oldDayPlan = z.object({
  date: z.string(), level: z.string(), windDownAt: date, bedtimeAt: date,
  sleepDebtMinutes: z.int(), reasonKey: z.string().nullish(),
  actionCount: z.int().nonnegative(),
  nextAction: z.object({ taskId: z.uuid(), nodeId: z.uuid(), title: z.string(), start: z.number() }).nullable(),
  hasConditionToday: z.boolean(),
  blocks: z.object({
    kind: z.enum(["focus", "break"]), start: z.number(), end: z.number(), title: z.string(),
    taskId: z.uuid().nullish(), stepId: z.uuid().nullish(),
  }).array(),
  events: z.object({ start: date, end: date, title: z.string(), noTaskOnly: z.boolean().nullish() }).array(),
  pacing: z.object({
    eased: z.boolean(), maxFocusBlocks: z.int(), breakMinutes: z.int(),
    longBreakMinutes: z.int(), longBreakEvery: z.int(),
  }),
  spread: z.object({
    taskId: z.uuid(), dueAt: date.nullish(), remainingMinutes: z.int(), unplacedMinutes: z.int(),
    remainingActions: z.int(), todayActions: z.int(), unplacedActions: z.int(),
    horizonComplete: z.boolean(), days: z.object({ date: z.string(), actionCount: z.int(), minutes: z.int() }).array(),
  }).array().nullish(),
});
