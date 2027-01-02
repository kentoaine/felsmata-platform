import { ACTION_PLACES, AI_ASSISTS, ESTIMATE_SOURCES } from "@felsmata/rhythm";
import { z } from "zod";
import { memoryColumns } from "./memory/memory-context";

export { BREAK_MINUTES, STEP_MINUTES } from "@felsmata/rhythm";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });

export const normalizedId = z.object({ id: uuid.toLowerCase() });

export const profileRow = z.object({
  user_id: uuid,
  display_name: z.string(),
  life_context: z.string(),
  bedtime_minutes: z.number().int(),
  wake_minutes: z.number().int(),
  morning_call_minutes: z.number().int().nullable(),
  ring_for_calls: z.boolean().optional(),
  morning_call_auto: z.boolean().optional(),
  evening_call_minutes: z.number().int().nullable(),
  evening_call_auto: z.boolean().optional(),
  metric_sources: z.record(z.string(), z.string()),
  onboarded_at: z.string().nullable(),
  ai_consent_version: z.string().nullish(),
  ai_consent_at: z.string().nullish(),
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

export const taskOrigin = z.object({
  kind: z.enum(["mail", "chat", "calendar", "document", "other"]),
  label: z.string(),
  excerpt: z.string().nullish(),
  url: z.string().nullish(),
});

const briefText = z.string().trim().min(1).max(200);
export const taskBrief = z.strictObject({
  statement: briefText,
  deliverable: briefText,
  assumptions: briefText.array().max(3),
});

export const taskRow = z.object({
  id: uuid,
  category_id: uuid.nullable(),
  project: z.string().nullish(),
  title: z.string(),
  goal: z.string(),
  brief: taskBrief.nullable().transform(value => value ?? undefined).optional(),
  due_at: z.string().nullable(),
  /** 通話で「この時刻から始める」と本人と決めた時刻。今日の計画で、この時刻以降の空きに先に置く。 */
  planned_at: z.string().nullish(),
  load: z.enum(["light", "normal", "heavy"]),
  decompose_failed: z.boolean(),
  status: z.enum(["inbox", "open", "done"]),
  source: z.enum(["manual", "call", "watch", "import", "mcp", "team"]),
  external_id: z.string().nullish(),
  origin: taskOrigin.nullish(),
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

export const taskWithSteps = taskRow.extend({
  fm_task_steps: stepRow.array(),
  fm_task_phases: phaseRow.array().default([]),
});
export type TaskWithSteps = z.infer<typeof taskWithSteps>;

const demand = z.union([z.literal(1), z.literal(2), z.literal(3)]);

/** 行動1個の大きさ。ゴールと、大きさを付ける前に作った行動は null。 */
export const actionSize = z.object({
  minutes: z.number().int().nullable(),
  minutes_source: z.enum(ESTIMATE_SOURCES).nullable(),
  demand_cognitive: demand.nullable(),
  demand_physical: demand.nullable(),
  demand_emotional: demand.nullable(),
  splittable: z.boolean().nullable(),
  ai_assist: z.enum(AI_ASSISTS).nullable(),
  place: z.enum(ACTION_PLACES).nullable(),
});
export type ActionSize = z.infer<typeof actionSize>;

// 取りかかった時刻や計測情報は個人タスクの応答にも含めない。
export const nodeRow = z.object({
  id: uuid,
  task_id: uuid,
  parent_id: uuid.nullable(),
  title: z.string(),
  done_criteria: z.string().nullable(),
  is_action: z.boolean(),
  position: z.number().int(),
  done_at: timestamp.nullable(),
  origin: z.enum(["ai", "user"]),
  phase_key: z.string().nullable(),
  prep_requested: z.boolean().optional(),
  progress_percent: z.literal([0, 25, 50, 75]).optional(),
  after_ids: uuid.array().nullish(),
  skippable: z.boolean().optional(),
  needs: z.string().array().nullish(),
  ...actionSize.shape,
});
export type NodeRow = z.infer<typeof nodeRow>;

const detailNode = nodeRow.transform(({ after_ids, skippable, needs, ...node }): NodeRow & { after?: string[] } => ({
  ...node,
  ...(node.is_action && after_ids ? { after: after_ids } : {}),
  ...(node.is_action && (needs || after_ids || skippable) ? { skippable, needs: needs ?? undefined } : {}),
}));

/** 配置と通話では、行動の大きさは取得し、タスク全体の見積もりと計測値は取得しない。旧工程の負荷は一歩の ID で引く。 */
export const planningFields = taskRow.pick({
  id: true, title: true, goal: true, due_at: true, planned_at: true, load: true, status: true,
  created_at: true, completed_at: true, decompose_failed: true, kind: true, quantity: true,
}).extend({ updated_at: timestamp.optional() });
export const planningNode = nodeRow.pick({
  id: true, parent_id: true, title: true, is_action: true, position: true, done_at: true, phase_key: true,
  prep_requested: true, progress_percent: true,
  after_ids: true, skippable: true, needs: true,
}).extend(actionSize.shape);
/** 分解のときに AI が作った選択式の質問のうち、本人がまだ答えていないもの。 */
export const taskQuestionRow = z.object({
  id: uuid,
  question: z.string(),
  options: z.string().array(),
  position: z.number().int(),
});
export type TaskQuestionRow = z.infer<typeof taskQuestionRow>;

export const planningTask = planningFields.extend({
  project: taskRow.shape.project,
  fm_task_nodes: planningNode.array().optional(),
  fm_task_preparations: z.object({ node_id: uuid.nullable(), summary: z.string().optional() }).array().optional(),
  fm_task_questions: taskQuestionRow.array().optional(),
  fm_task_steps: stepRow.pick({ id: true, title: true, position: true, phase_id: true, done_at: true }).array(),
  fm_task_phases: phaseRow.pick({ id: true, load: true }).array().default([]),
});
export type PlanningTask = z.infer<typeof planningTask>;

export const taskWithTree = taskWithSteps.extend({
  updated_at: timestamp,
  fm_task_nodes: detailNode.array(),
  fm_task_questions: taskQuestionRow.array().default([]),
});
export type TaskWithTree = z.infer<typeof taskWithTree>;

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
  kind: z.enum(["morning", "evening", "checkin", "nudge", "manual", "intake"]),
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
}).and(memoryColumns);
export type MemoryRow = z.infer<typeof memoryRow>;

export const busyInterval = z.object({
  start: timestamp, end: timestamp, title: z.string().max(80).default(""), noTaskOnly: z.boolean().optional(),
});
export type BusyInterval = z.infer<typeof busyInterval>;

const score = z.number().int().min(0).max(100);
export const capacitySignals = z.strictObject({
  version: z.literal(1),
  sleep: z.strictObject({
    lastNight: score.optional(), debt: score.optional(), regularity: score.optional(),
    nights: z.number().int().min(0).max(28),
  }).optional(),
  recovery: z.strictObject({
    hrv: score.optional(), restingHeartRate: score.optional(), days: z.number().int().min(0).max(60),
  }).optional(),
  subjective: z.strictObject({
    level: z.enum(["good", "usual", "tired", "exhausted"]), at: z.iso.datetime({ offset: true }),
  }).optional(),
  ease: z.boolean().optional(),
});

export const sleepNight = z.object({
  date: z.iso.date(),
  start: timestamp,
  end: timestamp,
  asleepMinutes: z.number().int().min(0).max(1440).optional(),
});
export type SleepNight = z.infer<typeof sleepNight>;
