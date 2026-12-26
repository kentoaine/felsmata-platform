import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  PlanningModelError, parseAvailabilityRule, parseCapacity, parseCheckIn, parseObserved, parsePlanProposal,
  parsePlanningCapacity, parseProposalImpact, parseProposalOperation, parseReasonCode, parseTask, parseWorkBlock,
  type CheckInCapacity, type PlanTaskStatus, type WorkBlockState,
} from "../src/index.js";

type Row = Record<string, unknown>;
const FROM = { start: "2026-11-16T00:00:00.000Z", end: "2026-11-16T00:25:00.000Z" };
const TO = { start: "2026-11-17T00:00:00.000Z", end: "2026-11-17T00:25:00.000Z" };
const DUE = "2026-11-20T08:00:00.000Z";
const task = (extra: Row = {}): Row => ({
  id: "task-report", title: "レポートの構成を整理する", dueAt: DUE, priority: 2, effort: "medium",
  estimatedMinutes: 120, remainingMinutes: 120, minBlockMinutes: 25, status: "planned",
  createdAt: "2026-11-15T00:00:00.000Z", ...extra,
});
const block = (extra: Row = {}): Row => ({
  id: "block-report-1", taskId: "task-report", ...FROM, state: "planned", version: 1, ...extra,
});
const rule = (extra: Row = {}): Row => ({
  id: "availability-weekday", weekday: 1, availableStart: "09:00", availableEnd: "17:00",
  bufferMinutes: 10, timeZone: "Asia/Tokyo", ...extra,
});
const checkIn = (extra: Row = {}): Row => ({
  observedAt: "2026-11-16T00:00:00.000Z", capacity: "unknown", canWorkNow: "unknown", source: "tap", ...extra,
});
const observed = (extra: Row = {}): Row => ({
  value: null, source: "fixture", receivedAt: "2026-11-16T00:00:00.000Z", permission: "unknown", ...extra,
});
const move = (extra: Row = {}): Row => ({
  type: "move", blockId: "block-report-1", expectedVersion: 1, from: { ...FROM }, to: { ...TO }, ...extra,
});
const skip = (extra: Row = {}): Row => ({
  type: "skip", blockId: "block-report-2", expectedVersion: 2, from: { ...TO }, ...extra,
});
const create = (extra: Row = {}): Row => ({
  type: "create", blockId: "block-report-3", taskId: "task-report",
  start: "2026-11-18T00:00:00.000Z", end: "2026-11-18T00:25:00.000Z", ...extra,
});
const rest = (extra: Row = {}): Row => ({
  type: "insert_rest", restId: "rest-1", start: FROM.start, end: "2026-11-16T00:15:00.000Z", ...extra,
});
const impact = (extra: Row = {}): Row => ({
  tasks: [
    { taskId: "task-report", dueAt: DUE, deadlineStatus: "on_track", shortageMinutes: 0 },
    { taskId: "task-short", dueAt: DUE, deadlineStatus: "shortage", shortageMinutes: 50 },
    { taskId: "task-unknown", deadlineStatus: "not_assessed", shortageMinutes: 0 },
  ],
  changeCount: 4, todayWorkMinutesDelta: -25, ...extra,
});
const proposal = (extra: Row = {}): Row => ({
  id: "proposal-1", reasonCodes: ["self_report_low", "time_shortage"], operations: [move(), skip(), create(), rest()],
  impact: impact(), inputHash: "0123456789abcdef".repeat(4), expiresAt: "2026-11-16T00:30:00.000Z", ...extra,
});

function invalid(parse: (value: unknown) => unknown, value: unknown): void {
  expect(() => parse(value)).toThrow(PlanningModelError);
}

describe("planning task contract", () => {
  it("distinguishes unknown, known zero and an estimate without rewriting task state", () => {
    expect(parseTask(task({ remainingMinutes: null })).remainingMinutes).toBeNull();
    expect(parseTask(task({ remainingMinutes: 0 })).remainingMinutes).toBe(0);
    expect(parseTask(task({ remainingMinutes: 0 })).status).toBe("planned");
    expect(parseTask(task({ remainingMinutes: 200, estimatedMinutes: 25 })).remainingMinutes).toBe(200);
    const minimal = { id: "t", title: "  次の一歩  ", priority: 1, status: "active", remainingMinutes: null };
    expect(parseTask(minimal)).toEqual({ ...minimal, title: "次の一歩" });
  });

  it.each<PlanTaskStatus>(["planned", "active", "completed", "deferred", "dropped"])("accepts canonical status %s", status => {
    expect(parseTask(task({ status })).status).toBe(status);
  });

  it.each(["open", "done", "unknown", null, 1])("does not silently map task status %s", status => {
    invalid(parseTask, task({ status }));
  });

  it.each([1, 1440])("accepts estimate boundary %s", estimatedMinutes => {
    expect(parseTask(task({ estimatedMinutes })).estimatedMinutes).toBe(estimatedMinutes);
  });

  it.each([0, 1441, -1, 25.5, NaN, Infinity, "25", null, true])("rejects invalid estimates %s", estimatedMinutes => {
    invalid(parseTask, task({ estimatedMinutes }));
  });

  it.each([0, 10080])("accepts remaining-time boundary %s", remainingMinutes => {
    expect(parseTask(task({ remainingMinutes })).remainingMinutes).toBe(remainingMinutes);
  });

  it.each([-1, 10081, 2.5, NaN, Infinity, "0", undefined])("rejects invalid remaining time %s", remainingMinutes => {
    invalid(parseTask, task({ remainingMinutes }));
  });

  it.each([
    { priority: 0 }, { priority: 4 }, { priority: 1.5 }, { priority: null }, { priority: Infinity },
    { minBlockMinutes: 4 }, { minBlockMinutes: 121 }, { minBlockMinutes: 25.5 }, { minBlockMinutes: null },
    { effort: "unknown" }, { effort: null }, { title: " " }, { title: "x".repeat(201) },
    { id: " " }, { id: "two words" }, { dueAt: null }, { createdAt: null }, { extra: true },
  ])("rejects malformed task fields %j", extra => invalid(parseTask, task(extra)));

  it("accepts all priority/effort and minimum-block boundaries without defaulting absent fields", () => {
    for (const priority of [1, 2, 3]) expect(parseTask(task({ priority })).priority).toBe(priority);
    for (const effort of ["low", "medium", "high"]) expect(parseTask(task({ effort })).effort).toBe(effort);
    for (const minBlockMinutes of [5, 120]) expect(parseTask(task({ minBlockMinutes })).minBlockMinutes).toBe(minBlockMinutes);
  });
});

describe("actual ISO dates and offset normalization", () => {
  it.each([
    ["2024-02-29T09:30:00+09:00", "2024-02-29T00:30:00.000Z"],
    ["2000-02-29T00:00Z", "2000-02-29T00:00:00.000Z"],
    ["0099-01-01T00:00:00Z", "0099-01-01T00:00:00.000Z"],
    ["2026-11-15T23:30:01.123456-02:00", "2026-11-16T01:30:01.123Z"],
  ])("normalizes %s without changing its civil date first", (value, expected) => {
    expect(parseTask(task({ dueAt: value })).dueAt).toBe(expected);
  });

  it.each([
    "2025-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-02-30T00:00:00Z", "2026-04-31T00:00:00Z",
    "2026-00-01T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-00T00:00:00Z", "2026-01-32T00:00:00Z",
    "2026-11-15T24:00:00Z", "2026-11-15T00:60:00Z", "2026-11-15T00:00:60Z", "2026-11-15T00:00:00",
    "2026-11-15", "2026-11-15 00:00:00Z", "2026-11-15T00:00:00+24:00", "2026-11-15T00:00:00+09:60",
    "2026-11-15T00:00:00+0900", "2026-11-15T00:00:00.1234567Z", "0000-01-01T00:00:00Z",
    "0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00", "not-a-date",
  ])("rejects invalid/non-explicit timestamp %s", dueAt => invalid(parseTask, task({ dueAt })));

  it("compares block instants rather than offset strings", () => {
    expect(parseWorkBlock(block({ start: "2026-11-16T09:00+09:00", end: "2026-11-16T00:25Z" })))
      .toMatchObject(FROM);
    invalid(parseWorkBlock, block({ start: "2026-11-16T09:00+09:00", end: "2026-11-16T00:00Z" }));
    invalid(parseWorkBlock, block({ start: "2026-11-16T09:00+09:00", end: "2026-11-16T00:25+01:00" }));
  });
});

describe("work blocks and availability", () => {
  it.each<WorkBlockState>(["planned", "started", "paused", "completed", "skipped"])("preserves block state %s without inferring progress", state => {
    expect(parseWorkBlock(block({ state }))).toEqual(block({ state }));
    expect(parseWorkBlock(block({ state, actualMinutes: 0 })).actualMinutes).toBe(0);
  });

  it.each([
    { state: "done" }, { actualMinutes: null }, { actualMinutes: -1 }, { actualMinutes: 10081 },
    { actualMinutes: 1.5 }, { version: 0 }, { version: 1.5 }, { version: Number.MAX_SAFE_INTEGER + 1 },
    { version: Infinity }, { end: FROM.start }, { proposalId: null }, { approved: true },
  ])("rejects malformed block fields %j", extra => invalid(parseWorkBlock, block(extra)));

  it("allows overnight intervals and absent actuals on completed blocks", () => {
    expect(parseWorkBlock(block({ end: "2026-11-17T00:00:00Z", state: "completed", proposalId: "proposal-1" })))
      .toMatchObject({ end: "2026-11-17T00:00:00.000Z", state: "completed", proposalId: "proposal-1" });
    expect(parseWorkBlock(block({ state: "completed" }))).not.toHaveProperty("actualMinutes");
  });

  it("accepts everyday or weekday rules, including zero buffer", () => {
    const { weekday: _weekday, ...everyDay } = rule();
    expect(parseAvailabilityRule(everyDay)).not.toHaveProperty("weekday");
    for (let weekday = 0; weekday <= 6; weekday++) expect(parseAvailabilityRule(rule({ weekday })).weekday).toBe(weekday);
    expect(parseAvailabilityRule(rule({ bufferMinutes: 0, timeZone: "UTC" })).bufferMinutes).toBe(0);
    expect(parseAvailabilityRule(rule({ bufferMinutes: 120 })).bufferMinutes).toBe(120);
  });

  it.each([
    { weekday: -1 }, { weekday: 7 }, { weekday: 1.5 }, { weekday: null }, { availableStart: "9:00" },
    { availableStart: "09:60" }, { availableEnd: "24:00" }, { availableEnd: "09:00" }, { availableEnd: "08:00" },
    { bufferMinutes: -1 }, { bufferMinutes: 121 }, { bufferMinutes: 1.5 }, { timeZone: "Mars/Base" },
    { timeZone: "+09:00" }, { timeZone: " Asia/Tokyo" }, { timeZone: "" }, { timeZone: null }, { extra: "private" },
  ])("rejects malformed availability %j", extra => invalid(parseAvailabilityRule, rule(extra)));
});

describe("self-report and observation boundaries", () => {
  it.each<CheckInCapacity>(["high", "medium", "low", "unknown"])("preserves self report %s", capacity => {
    expect(parseCapacity(capacity)).toBe(capacity);
    expect(parseCheckIn(checkIn({ capacity })).capacity).toBe(capacity);
  });

  it("does not infer capacity from canWorkNow or supply missing self reports", () => {
    expect(parseCheckIn(checkIn({ capacity: "unknown", canWorkNow: "yes" })).capacity).toBe("unknown");
    for (const capacity of [null, undefined, "standard", "stressed"]) invalid(parseCheckIn, checkIn({ capacity }));
    for (const canWorkNow of [null, "maybe", true]) invalid(parseCheckIn, checkIn({ canWorkNow }));
    for (const source of [null, "sensor", "ai"]) invalid(parseCheckIn, checkIn({ source }));
    invalid(parseCheckIn, checkIn({ heartRate: 70 }));
    for (const canWorkNow of ["yes", "partly", "no", "unknown"]) {
      expect(parseCheckIn(checkIn({ canWorkNow, source: "call" }))).toMatchObject({ canWorkNow, source: "call" });
    }
    const { canWorkNow: _answer, ...withoutAnswer } = checkIn();
    expect(parseCheckIn(withoutAnswer)).not.toHaveProperty("canWorkNow");
  });

  it("keeps planning labels separate from raw self reports", () => {
    for (const label of ["light_first", "standard", "heavy_ok", "unknown"]) expect(parsePlanningCapacity(label)).toBe(label);
    for (const label of [null, "high", "low", "good"]) invalid(parsePlanningCapacity, label);
    invalid(parseCapacity, "heavy_ok");
    invalid(parseCapacity, null);
  });

  it("preserves missing data independently of every permission and bypasses the value callback", () => {
    const parseValue = vi.fn(parseCapacity);
    for (const permission of ["granted", "denied", "not_requested", "unknown"]) {
      expect(parseObserved(observed({ permission }), parseValue)).toMatchObject({ value: null, permission });
    }
    expect(parseValue).not.toHaveBeenCalled();
    expect(parseObserved(observed({ value: "unknown", permission: "granted" }), parseValue).value).toBe("unknown");
    expect(parseObserved(observed({ value: "low", permission: "denied" }), parseValue).value).toBe("low");
    expect(parseValue).toHaveBeenCalledTimes(2);
  });

  it("uses the callback's validated value and sanitizes callback failures", () => {
    expect(parseObserved(observed({ value: "25" }), value => Number(value)).value).toBe(25);
    try {
      parseObserved(observed({ value: "private observation" }), () => { throw new Error("private observation"); });
      throw new Error("expected parser failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PlanningModelError);
      expect((error as PlanningModelError).field).toBe("observed.value");
      expect(String(error)).not.toContain("private observation");
    }
    invalid(value => parseObserved(value, () => undefined), observed({ value: "valid input" }));
  });

  it.each([
    { value: undefined }, { permission: "authorized" }, { permission: null }, { confidence: -0.1 },
    { confidence: 1.1 }, { confidence: NaN }, { confidence: null }, { observedAt: null },
    { receivedAt: "2026-02-30T00:00:00Z" }, { source: "" }, { source: null }, { extra: true },
  ])("rejects malformed observation metadata %j", extra => {
    invalid(value => parseObserved(value, parseCapacity), observed(extra));
  });

  it("accepts fractional confidence and does not fabricate observation time", () => {
    for (const confidence of [0, 0.5, 1]) {
      const result = parseObserved(observed({ confidence }), parseCapacity);
      expect(result.confidence).toBe(confidence);
      expect(result).not.toHaveProperty("observedAt");
    }
  });
});

describe("proposal operations and impact", () => {
  it("accepts all four operation kinds with only identifiers and timestamps", () => {
    for (const value of [move(), skip(), create(), rest()]) expect(parseProposalOperation(value)).toEqual(value);
  });

  it.each([
    move({ to: { ...TO, end: "2026-11-17T00:26:00Z" } }), move({ to: FROM }),
    move({ to: { start: "2026-11-16T09:00+09:00", end: "2026-11-16T09:25+09:00" } }),
    move({ from: { ...FROM, title: "not allowed" } }), move({ to: { ...TO, extra: true } }),
    move({ expectedVersion: 0 }), move({ expectedVersion: 1.5 }), move({ taskId: "mixed-kind-field" }),
    skip({ to: TO }), skip({ from: null }), create({ expectedVersion: 1 }), create({ end: TO.start }),
    create({ taskId: null }), create({ title: "private title" }), rest({ blockId: "mixed-kind-field" }),
    rest({ end: FROM.start }), rest({ restId: "" }), { type: "write_calendar", ...TO },
  ])("rejects inconsistent/mixed operation %j", value => invalid(parseProposalOperation, value));

  it("accepts equivalent durations expressed using different UTC offsets", () => {
    expect(parseProposalOperation(move({ to: { start: "2026-11-17T09:00+09:00", end: "2026-11-17T01:25+01:00" } })))
      .toEqual(move());
  });

  it.each([
    [move(), move()], [move(), skip({ blockId: "block-report-1" })],
    [skip(), skip()], [create(), create()], [create(), move({ blockId: "block-report-3" })],
    [skip(), create({ blockId: "block-report-2" })], [rest(), rest()],
  ])("rejects repeated or conflicting target operations %j", (...operations) => {
    invalid(parsePlanProposal, proposal({ operations, impact: impact({ changeCount: operations.length }) }));
  });

  it("allows distinct block swaps and keeps block/rest identity namespaces separate", () => {
    const operations = [move(), move({ blockId: "block-report-2", from: TO, to: FROM }), rest({ restId: "block-report-1" })];
    expect(parsePlanProposal(proposal({ operations, impact: impact({ changeCount: 3 }) })).operations).toHaveLength(3);
  });

  it("preserves unassessed deadlines without equating zero shortage with on-track", () => {
    const result = parseProposalImpact(impact());
    expect(result.tasks[2]).toEqual({ taskId: "task-unknown", deadlineStatus: "not_assessed", shortageMinutes: 0 });
    expect(parseProposalImpact(impact({ tasks: [], changeCount: 0, todayWorkMinutesDelta: 0 })).tasks).toEqual([]);
  });

  it.each([
    { deadlineStatus: "shortage", shortageMinutes: 0, dueAt: DUE },
    { deadlineStatus: "on_track", shortageMinutes: 1, dueAt: DUE },
    { deadlineStatus: "on_track", shortageMinutes: 0 },
    { deadlineStatus: "shortage", shortageMinutes: 1 },
    { deadlineStatus: "not_assessed", shortageMinutes: 1 },
    { deadlineStatus: "good", shortageMinutes: 0 },
    { deadlineStatus: "not_assessed", shortageMinutes: -1 },
    { deadlineStatus: "shortage", shortageMinutes: 10081, dueAt: DUE },
    { deadlineStatus: "shortage", shortageMinutes: 1.5, dueAt: DUE },
    { deadlineStatus: "not_assessed", shortageMinutes: 0, title: "private title" },
  ])("rejects contradictory/malformed task impact %j", value => {
    invalid(parseProposalImpact, impact({ tasks: [{ taskId: "task-report", ...value }] }));
  });

  it.each([
    { changeCount: -1 }, { changeCount: 1.5 }, { todayWorkMinutesDelta: 1441 },
    { todayWorkMinutesDelta: -1441 }, { todayWorkMinutesDelta: NaN }, { extra: true },
    { tasks: [
      { taskId: "same", deadlineStatus: "not_assessed", shortageMinutes: 0 },
      { taskId: "same", deadlineStatus: "not_assessed", shortageMinutes: 0 },
    ] },
  ])("rejects malformed aggregate impact %j", extra => invalid(parseProposalImpact, impact(extra)));

  it("uses a closed vocabulary for reasons without accepting free-text health claims", () => {
    const reasons = ["self_report_low", "long_commitment_next", "deadline_risk", "missed_block",
      "new_task", "calendar_changed", "time_shortage", "user_request"];
    expect(reasons.map(parseReasonCode)).toEqual(reasons);
    for (const reason of ["stress_high", "diagnosis", "医学的助言", "unknown", null]) invalid(parseReasonCode, reason);
  });

  it.each([
    { reasonCodes: [] }, { reasonCodes: ["user_request", "user_request"] }, { reasonCodes: ["stress_high"] },
    { operations: [] }, { impact: impact({ changeCount: 3 }) }, { inputHash: "" }, { expiresAt: "invalid" },
    { approved: true }, { operations: new Array(1), impact: impact({ changeCount: 1 }) },
  ])("rejects malformed proposal %j", extra => invalid(parsePlanProposal, proposal(extra)));

  it("parses deterministically without consulting current time or applying operations", () => {
    const input = proposal({ expiresAt: "2000-01-01T00:00:00Z" });
    const original = structuredClone(input);
    const first = parsePlanProposal(input);
    expect(parsePlanProposal(input)).toEqual(first);
    expect(first.expiresAt).toBe("2000-01-01T00:00:00.000Z");
    expect(input).toEqual(original);
    expect(first.operations).not.toBe(input.operations);
  });
});

describe("strict records and shared iOS fixture", () => {
  it("rejects missing required values and non-records at every public model boundary", () => {
    const parsers = [parseTask, parseWorkBlock, parseAvailabilityRule, parseCheckIn, parseProposalOperation,
      parseProposalImpact, parsePlanProposal, (value: unknown) => parseObserved(value, parseCapacity)];
    for (const parse of parsers) {
      for (const value of [null, undefined, [], "object", 1, true, new Date(), {}]) invalid(parse, value);
    }
  });

  it("does not echo unknown keys or input values in parser errors", () => {
    const value = task({ "private-key-with-health-data": "sensitive value" });
    try {
      parseTask(value);
      throw new Error("expected parser failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PlanningModelError);
      expect((error as PlanningModelError).field).toBe("task");
      expect(String(error)).not.toMatch(/private-key|sensitive|レポート/);
    }
    invalid(parseTask, { ...task(), [Symbol("extra")]: true });
  });

  it("matches the canonical fixture shared with the later Swift models", () => {
    const fixture = {
      schema: "planning-v2",
      tasks: [parseTask(task()), parseTask({ id: "task-unknown", title: "未見積もりの作業", priority: 2, remainingMinutes: null, status: "planned" }),
        parseTask(task({ id: "task-finished", remainingMinutes: 0, status: "completed" }))],
      workBlocks: [parseWorkBlock(block()), parseWorkBlock(block({ id: "block-finished", state: "completed", actualMinutes: 20, version: 2 }))],
      availabilityRules: [parseAvailabilityRule(rule())],
      checkIns: [parseCheckIn(checkIn()), parseCheckIn(checkIn({ capacity: "low", canWorkNow: "partly", source: "call" }))],
      observations: [parseObserved(observed({ permission: "granted" }), parseCapacity),
        parseObserved(observed({ permission: "denied" }), parseCapacity),
        parseObserved(observed({ value: "unknown", permission: "granted", confidence: 1 }), parseCapacity)],
      proposal: parsePlanProposal(proposal()),
    };
    const path = new URL("../fixtures/planning-v2.json", import.meta.url);
    const output = JSON.stringify(fixture, null, 2) + "\n";
    if (process.env.UPDATE_FIXTURES || !existsSync(path)) writeFileSync(path, output);
    expect(readFileSync(path, "utf8")).toBe(output);
    const decoded = JSON.parse(output) as typeof fixture;
    expect(decoded.tasks.map(parseTask)).toEqual(fixture.tasks);
    expect(decoded.workBlocks.map(parseWorkBlock)).toEqual(fixture.workBlocks);
    expect(decoded.availabilityRules.map(parseAvailabilityRule)).toEqual(fixture.availabilityRules);
    expect(decoded.checkIns.map(parseCheckIn)).toEqual(fixture.checkIns);
    expect(decoded.observations.map(value => parseObserved(value, parseCapacity))).toEqual(fixture.observations);
    expect(parsePlanProposal(decoded.proposal)).toEqual(fixture.proposal);
  });
});
