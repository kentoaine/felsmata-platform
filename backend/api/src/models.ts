import { z } from "zod";

export { BREAK_MINUTES, STEP_MINUTES } from "@felsmata/rhythm";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });

export const profileRow = z.object({
  user_id: uuid,
  display_name: z.string(),
  life_context: z.string(),
  bedtime_minutes: z.number().int(),
  wake_minutes: z.number().int(),
  morning_call_minutes: z.number().int().nullable(),
  evening_call_minutes: z.number().int().nullable(),
  metric_sources: z.record(z.string(), z.string()),
  onboarded_at: z.string().nullable(),
});
export type ProfileRow = z.infer<typeof profileRow>;

export const categoryRow = z.object({
  id: uuid,
  name: z.string(),
  color: z.string(),
  position: z.number().int(),
});
export type CategoryRow = z.infer<typeof categoryRow>;

export const stepRow = z.object({
  id: uuid,
  task_id: uuid,
  title: z.string(),
  minutes: z.number().int(),
  position: z.number().int(),
  done_at: z.string().nullable(),
  phase_id: uuid.nullish(),
});
export type StepRow = z.infer<typeof stepRow>;

export const taskRow = z.object({
  id: uuid,
  category_id: uuid.nullable(),
  title: z.string(),
  goal: z.string(),
  due_at: z.string().nullable(),
  /** 通話で「この時刻から始める」と本人と決めた時刻。今日の計画で、この時刻以降の空きに先に置く。 */
  planned_at: z.string().nullish(),
  load: z.enum(["light", "normal", "heavy"]),
  decompose_failed: z.boolean(),
  status: z.enum(["inbox", "open", "done"]),
  source: z.enum(["manual", "call", "watch", "import", "mcp", "team"]),
  created_at: z.string(),
  completed_at: z.string().nullable(),
  kind: z.string().nullish(),
  quantity: z.number().int().nullish(),
  estimate_minutes: z.number().int().nullish(),
  estimate_source: z.enum(["table", "llm", "stated"]).nullish(),
  estimate_scale: z.number().nullish(),
});
export type TaskRow = z.infer<typeof taskRow>;

export const phaseRow = z.object({
  id: uuid,
  task_id: uuid,
  phase_key: z.string(),
  title: z.string(),
  todo: z.string(),
  minutes: z.number().int(),
  base_minutes: z.number().int(),
  load: z.enum(["light", "normal", "heavy"]),
  position: z.number().int(),
  skipped: z.boolean(),
});
export type PhaseRow = z.infer<typeof phaseRow>;

export const prepRow = z.object({
  id: uuid,
  status: z.enum(["pending", "claimed", "done", "expired"]),
  starts_at: z.string(),
  step_title: z.string(),
  result: z.string().nullable(),
  result_links: z.array(z.object({ title: z.string(), url: z.string() })),
  result_next_step: z.string().nullable(),
  completed_at: z.string().nullable(),
});
export type PrepRow = z.infer<typeof prepRow>;

export const taskWithSteps = taskRow.extend({
  fm_task_steps: stepRow.array(),
  fm_task_phases: phaseRow.array().default([]),
  fm_prep_requests: prepRow.array().optional(),
});
export type TaskWithSteps = z.infer<typeof taskWithSteps>;

/** 軸ごとの段階。値の意味は @felsmata/rhythm の AxisBand。 */
export const axisBand = z.enum(["high", "mid", "low"]);

export const conditionRow = z.object({
  day: z.iso.date(),
  score: z.number().int(),
  level: z.enum(["low", "steady", "good"]),
  sleep_score: z.number().int().nullable(),
  recovery_score: z.number().int().nullable(),
  schedule_score: z.number().int().nullable(),
  sleep_band: axisBand.nullable(),
  recovery_band: axisBand.nullable(),
  schedule_band: axisBand.nullable(),
});
export type ConditionRow = z.infer<typeof conditionRow>;
export type ConditionLevel = ConditionRow["level"];

export const callRow = z.object({
  id: uuid,
  kind: z.enum(["morning", "evening", "checkin", "nudge", "manual"]),
  conversation_id: z.string().nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  summary: z.string(),
});
export type CallRow = z.infer<typeof callRow>;
export type CallKind = CallRow["kind"];

export const callItemRow = z.object({
  id: uuid,
  call_id: uuid,
  item_group: z.enum(["task", "plan", "memory"]),
  title: z.string(),
  detail: z.record(z.string(), z.unknown()),
  accepted: z.boolean().nullable(),
});
export type CallItemRow = z.infer<typeof callItemRow>;

export const memoryRow = z.object({
  id: uuid,
  kind: z.enum(["short", "long"]),
  body: z.string(),
  expires_at: z.string().nullable(),
  created_at: z.string(),
});
export type MemoryRow = z.infer<typeof memoryRow>;

export const busyInterval = z.object({
  start: timestamp, end: timestamp, title: z.string().max(80).default(""), noTaskOnly: z.boolean().optional(),
});
export type BusyInterval = z.infer<typeof busyInterval>;

export const sleepNight = z.object({
  date: z.iso.date(),
  start: timestamp,
  end: timestamp,
  asleepMinutes: z.number().int().min(0).max(1440).optional(),
});
export type SleepNight = z.infer<typeof sleepNight>;
