/**
 * Planning v2's additive boundary models. These do not change TaskItem or the
 * existing daily planner. Parsing validates data, never schedules or applies it.
 */
export type EffortLevel = "low" | "medium" | "high";
export type CheckInCapacity = "high" | "medium" | "low" | "unknown";
export type PlanningCapacity = "light_first" | "standard" | "heavy_ok" | "unknown";
export type PlanTaskStatus = "planned" | "active" | "completed" | "deferred" | "dropped";
export type WorkBlockState = "planned" | "started" | "paused" | "completed" | "skipped";
export type ObservationPermission = "granted" | "denied" | "not_requested" | "unknown";
export type ReasonCode = "self_report_low" | "long_commitment_next" | "deadline_risk" | "missed_block"
  | "new_task" | "calendar_changed" | "time_shortage" | "user_request";

export interface PlanTask {
  id: string;
  title: string;
  dueAt?: string;
  priority: 1 | 2 | 3;
  effort?: EffortLevel;
  /** Optional original estimate; the bounds match the existing task API. */
  estimatedMinutes?: number;
  /** null means remaining work is unknown; zero is known, even if an original estimate exists. */
  remainingMinutes: number | null;
  minBlockMinutes?: number;
  status: PlanTaskStatus;
  /** Optional until the Worker supplies creation order for horizon scheduling. */
  createdAt?: string;
}

export interface WorkBlock {
  id: string;
  taskId: string;
  start: string;
  end: string;
  state: WorkBlockState;
  /** Absent means unreported. Elapsed time must not supply this value. */
  actualMinutes?: number;
  /** Revisions start at one; a proposal references the revision it observed. */
  version: number;
  proposalId?: string;
  // Whether a planned block is approved/fixed is an S3 contract, not inferred
  // from proposalId, state, elapsed time, or the presence of actualMinutes.
}

export interface AvailabilityRule {
  id: string;
  /** JavaScript weekday numbering: Sunday = 0. Absent applies every day. */
  weekday?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  availableStart: string;
  availableEnd: string;
  bufferMinutes: number;
  timeZone: string;
}

export interface CheckIn {
  observedAt: string;
  capacity: CheckInCapacity;
  canWorkNow?: "yes" | "partly" | "no" | "unknown";
  source: "call" | "tap";
}

export interface Observed<T> {
  value: T | null;
  source: string;
  observedAt?: string;
  receivedAt: string;
  permission: ObservationPermission;
  confidence?: number;
}

export interface ProposalInterval { start: string; end: string }

/** IDs and times only: no task titles, free text, or calendar-write operations. */
export type ProposalOperation =
  | { type: "move"; blockId: string; expectedVersion: number; from: ProposalInterval; to: ProposalInterval }
  | { type: "skip"; blockId: string; expectedVersion: number; from: ProposalInterval }
  | { type: "create"; blockId: string; taskId: string; start: string; end: string }
  | { type: "insert_rest"; restId: string; start: string; end: string };

export interface ProposalTaskImpact {
  taskId: string;
  dueAt?: string;
  /** No deadline or insufficient inputs must not be described as on track. */
  deadlineStatus: "on_track" | "shortage" | "not_assessed";
  shortageMinutes: number;
}

export interface ProposalImpact {
  tasks: ProposalTaskImpact[];
  /** One per operation, including inserted rests. */
  changeCount: number;
  todayWorkMinutesDelta: number;
}

export interface PlanProposal {
  id: string;
  reasonCodes: ReasonCode[];
  operations: ProposalOperation[];
  impact: ProposalImpact;
  /** Opaque here; S4 computes the hash of normalized planning inputs. */
  inputHash: string;
  expiresAt: string;
}

/** Only schema paths are reported; input values and unknown key names are not. */
export class PlanningModelError extends Error {
  constructor(readonly field: string) {
    super(`Invalid planning field: ${field}`);
    this.name = "PlanningModelError";
  }
}

const TASK_STATUSES = ["planned", "active", "completed", "deferred", "dropped"] as const;
const BLOCK_STATES = ["planned", "started", "paused", "completed", "skipped"] as const;
const REASONS = ["self_report_low", "long_commitment_next", "deadline_risk", "missed_block",
  "new_task", "calendar_changed", "time_shortage", "user_request"] as const;
type Row = Record<string, unknown>;
const fail = (field: string): never => { throw new PlanningModelError(field); };

function record(value: unknown, keys: readonly string[], field: string): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail(field);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return fail(field);
  if (Reflect.ownKeys(value).some(key => typeof key !== "string" || !keys.includes(key))) return fail(field);
  return value as Row;
}

function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) return fail(field);
  return value.trim();
}

/** IDs remain opaque, like existing rhythm IDs; UUID/ownership checks belong to the API boundary. */
function id(value: unknown, field: string): string {
  const result = text(value, field);
  if (/\s|[\u0000-\u001f\u007f]/u.test(result)) return fail(field);
  return result;
}

function number(value: unknown, field: string, min: number, max: number, integer = true): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max
    || (integer && !Number.isSafeInteger(value))) return fail(field);
  return value;
}

function oneOf<T extends string>(value: unknown, field: string, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) return fail(field);
  return value as T;
}

/**
 * Explicit-offset ISO timestamps only. Check the civil date before Date.parse,
 * which otherwise silently turns February 30 into March. Normalize to UTC
 * milliseconds, matching the existing Worker timestamp boundary (up to six
 * fractional digits are accepted; sub-millisecond precision is not retained).
 */
function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return fail(field);
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts) return fail(field);
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  const hour = Number(parts[4]), minute = Number(parts[5]), second = Number(parts[6] ?? 0);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const offset = parts[8]!;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!
    || hour > 23 || minute > 59 || second > 59
    || (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59))) return fail(field);
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return fail(field);
  const result = new Date(milliseconds).toISOString();
  if (!/^\d{4}-/.test(result) || result.startsWith("0000-")) return fail(field);
  return result;
}

function interval(row: Row, field: string): ProposalInterval {
  const start = instant(row.start, `${field}.start`), end = instant(row.end, `${field}.end`);
  if (Date.parse(end) <= Date.parse(start)) return fail(`${field}.end`);
  return { start, end };
}

function clock(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return fail(field);
  return value;
}

function zone(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.trim() !== value || /^[+-]/.test(value)) return fail(field);
  try { return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return fail(field); }
}

function list<T>(value: unknown, field: string, parse: (item: unknown, path: string) => T, min = 0): T[] {
  if (!Array.isArray(value) || value.length < min) return fail(field);
  return Array.from(value, (item, index) => parse(item, `${field}[${index}]`));
}

function unique(values: string[], field: string): void {
  if (new Set(values).size !== values.length) fail(field);
}

export function parseCapacity(value: unknown): CheckInCapacity {
  return oneOf(value, "capacity", ["high", "medium", "low", "unknown"]);
}

export function parsePlanningCapacity(value: unknown): PlanningCapacity {
  return oneOf(value, "planningCapacity", ["light_first", "standard", "heavy_ok", "unknown"]);
}

export function parseReasonCode(value: unknown): ReasonCode { return oneOf(value, "reasonCode", REASONS); }

export function parseTask(value: unknown): PlanTask {
  const row = record(value, ["id", "title", "dueAt", "priority", "effort", "estimatedMinutes", "remainingMinutes",
    "minBlockMinutes", "status", "createdAt"], "task");
  // Legacy DB open/done values are deliberately not accepted as new enum values.
  // The later Worker adapter must explicitly map them to planned/completed.
  const result: PlanTask = {
    id: id(row.id, "task.id"), title: text(row.title, "task.title"),
    priority: number(row.priority, "task.priority", 1, 3) as PlanTask["priority"],
    remainingMinutes: row.remainingMinutes === null ? null : number(row.remainingMinutes, "task.remainingMinutes", 0, 10080),
    status: oneOf(row.status, "task.status", TASK_STATUSES),
  };
  if (row.dueAt !== undefined) result.dueAt = instant(row.dueAt, "task.dueAt");
  if (row.effort !== undefined) result.effort = oneOf(row.effort, "task.effort", ["low", "medium", "high"] as const);
  if (row.estimatedMinutes !== undefined) result.estimatedMinutes = number(row.estimatedMinutes, "task.estimatedMinutes", 1, 1440);
  if (row.minBlockMinutes !== undefined) result.minBlockMinutes = number(row.minBlockMinutes, "task.minBlockMinutes", 5, 120);
  if (row.createdAt !== undefined) result.createdAt = instant(row.createdAt, "task.createdAt");
  return result;
}

export function parseWorkBlock(value: unknown): WorkBlock {
  const row = record(value, ["id", "taskId", "start", "end", "state", "actualMinutes", "version", "proposalId"], "workBlock");
  const result: WorkBlock = {
    id: id(row.id, "workBlock.id"), taskId: id(row.taskId, "workBlock.taskId"), ...interval(row, "workBlock"),
    state: oneOf(row.state, "workBlock.state", BLOCK_STATES),
    version: number(row.version, "workBlock.version", 1, Number.MAX_SAFE_INTEGER),
  };
  if (row.actualMinutes !== undefined) result.actualMinutes = number(row.actualMinutes, "workBlock.actualMinutes", 0, 10080);
  if (row.proposalId !== undefined) result.proposalId = id(row.proposalId, "workBlock.proposalId");
  return result;
}

export function parseAvailabilityRule(value: unknown): AvailabilityRule {
  const row = record(value, ["id", "weekday", "availableStart", "availableEnd", "bufferMinutes", "timeZone"], "availabilityRule");
  const result: AvailabilityRule = {
    id: id(row.id, "availabilityRule.id"), availableStart: clock(row.availableStart, "availabilityRule.availableStart"),
    availableEnd: clock(row.availableEnd, "availabilityRule.availableEnd"),
    bufferMinutes: number(row.bufferMinutes, "availabilityRule.bufferMinutes", 0, 120),
    timeZone: zone(row.timeZone, "availabilityRule.timeZone"),
  };
  // A rule is within one civil day. Overnight availability needs separate rules.
  if (result.availableEnd <= result.availableStart) fail("availabilityRule.availableEnd");
  if (row.weekday !== undefined) result.weekday = number(row.weekday, "availabilityRule.weekday", 0, 6) as AvailabilityRule["weekday"];
  return result;
}

export function parseCheckIn(value: unknown): CheckIn {
  const row = record(value, ["observedAt", "capacity", "canWorkNow", "source"], "checkIn");
  const result: CheckIn = {
    observedAt: instant(row.observedAt, "checkIn.observedAt"),
    capacity: oneOf(row.capacity, "checkIn.capacity", ["high", "medium", "low", "unknown"]),
    source: oneOf(row.source, "checkIn.source", ["call", "tap"]),
  };
  if (row.canWorkNow !== undefined) result.canWorkNow = oneOf(row.canWorkNow, "checkIn.canWorkNow", ["yes", "partly", "no", "unknown"] as const);
  return result;
}

/** The caller validates the domain value. Permission never replaces or invents it. */
export function parseObserved<T>(value: unknown, parseValue: (value: unknown) => T): Observed<T> {
  const row = record(value, ["value", "source", "observedAt", "receivedAt", "permission", "confidence"], "observed");
  if (row.value === undefined) fail("observed.value");
  const result: Observed<T> = {
    value: null, source: text(row.source, "observed.source"), receivedAt: instant(row.receivedAt, "observed.receivedAt"),
    permission: oneOf(row.permission, "observed.permission", ["granted", "denied", "not_requested", "unknown"]),
  };
  if (row.observedAt !== undefined) result.observedAt = instant(row.observedAt, "observed.observedAt");
  if (row.confidence !== undefined) result.confidence = number(row.confidence, "observed.confidence", 0, 1, false);
  if (row.value !== null) {
    // Callback errors may contain the raw value. Do not expose them at this boundary.
    try { result.value = parseValue(row.value); }
    catch { fail("observed.value"); }
    if (result.value === undefined) fail("observed.value");
  }
  return result;
}

function operation(value: unknown, field: string): ProposalOperation {
  const base = record(value, ["type", "blockId", "expectedVersion", "from", "to", "taskId", "start", "end", "restId"], field);
  const type = oneOf(base.type, `${field}.type`, ["move", "skip", "create", "insert_rest"]);
  if (type === "move" || type === "skip") {
    const row = record(value, type === "move" ? ["type", "blockId", "expectedVersion", "from", "to"]
      : ["type", "blockId", "expectedVersion", "from"], field);
    const blockId = id(row.blockId, `${field}.blockId`);
    const expectedVersion = number(row.expectedVersion, `${field}.expectedVersion`, 1, Number.MAX_SAFE_INTEGER);
    const from = interval(record(row.from, ["start", "end"], `${field}.from`), `${field}.from`);
    if (type === "skip") return { type, blockId, expectedVersion, from };
    const to = interval(record(row.to, ["start", "end"], `${field}.to`), `${field}.to`);
    if (Date.parse(from.end) - Date.parse(from.start) !== Date.parse(to.end) - Date.parse(to.start)
      || from.start === to.start) fail(`${field}.to`);
    return { type, blockId, expectedVersion, from, to };
  }
  if (type === "create") {
    const row = record(value, ["type", "blockId", "taskId", "start", "end"], field);
    return { type, blockId: id(row.blockId, `${field}.blockId`), taskId: id(row.taskId, `${field}.taskId`), ...interval(row, field) };
  }
  const row = record(value, ["type", "restId", "start", "end"], field);
  // Rest persistence and application are defined in S4, not fabricated as a task block here.
  return { type, restId: id(row.restId, `${field}.restId`), ...interval(row, field) };
}

export function parseProposalOperation(value: unknown): ProposalOperation { return operation(value, "operation"); }

function taskImpact(value: unknown, field: string): ProposalTaskImpact {
  const row = record(value, ["taskId", "dueAt", "deadlineStatus", "shortageMinutes"], field);
  const result: ProposalTaskImpact = {
    taskId: id(row.taskId, `${field}.taskId`),
    deadlineStatus: oneOf(row.deadlineStatus, `${field}.deadlineStatus`, ["on_track", "shortage", "not_assessed"]),
    shortageMinutes: number(row.shortageMinutes, `${field}.shortageMinutes`, 0, 10080),
  };
  if (row.dueAt !== undefined) result.dueAt = instant(row.dueAt, `${field}.dueAt`);
  if (result.deadlineStatus !== "not_assessed" && result.dueAt === undefined) fail(`${field}.dueAt`);
  if ((result.deadlineStatus === "shortage") !== (result.shortageMinutes > 0)) fail(`${field}.shortageMinutes`);
  return result;
}

export function parseProposalImpact(value: unknown): ProposalImpact {
  const row = record(value, ["tasks", "changeCount", "todayWorkMinutesDelta"], "impact");
  const tasks = list(row.tasks, "impact.tasks", taskImpact);
  unique(tasks.map(task => task.taskId), "impact.tasks");
  return {
    tasks, changeCount: number(row.changeCount, "impact.changeCount", 0, Number.MAX_SAFE_INTEGER),
    todayWorkMinutesDelta: number(row.todayWorkMinutesDelta, "impact.todayWorkMinutesDelta", -1440, 1440),
  };
}

export function parsePlanProposal(value: unknown): PlanProposal {
  const row = record(value, ["id", "reasonCodes", "operations", "impact", "inputHash", "expiresAt"], "proposal");
  const reasonCodes = list(row.reasonCodes, "proposal.reasonCodes", (item, field) => oneOf(item, field, REASONS), 1);
  unique(reasonCodes, "proposal.reasonCodes");
  const operations = list(row.operations, "proposal.operations", operation, 1);
  // One change per existing/new block; rest IDs have a separate namespace.
  unique(operations.filter(op => op.type !== "insert_rest").map(op => op.blockId), "proposal.operations");
  unique(operations.filter(op => op.type === "insert_rest").map(op => op.restId), "proposal.operations");
  const impact = parseProposalImpact(row.impact);
  if (impact.changeCount !== operations.length) fail("impact.changeCount");
  // Ownership, live revisions/state, approvals, expiry and final-plan conflicts
  // need current context and are checked later. Parsing never reads a clock.
  return {
    id: id(row.id, "proposal.id"), reasonCodes, operations, impact,
    inputHash: id(row.inputHash, "proposal.inputHash"), expiresAt: instant(row.expiresAt, "proposal.expiresAt"),
  };
}
