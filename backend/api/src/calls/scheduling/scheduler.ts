import { DurableObject } from "cloudflare:workers";
import { addDays, localDate, planDateFor, planDayStart } from "@felsmata/rhythm";
import { deliverBackgroundPush, deliverCallAlert, deliverVoipPush, type ApnsEnvironment, type Delivery, type PushDevice, type PushResult } from "./apns";
import {
  NUDGE_AFTER_MS, canNudge, canRetry, deferForFocus, focusEnd, focusReminder, focusTime, isAtRisk, nextLadderTime, placeAnchor,
  placeNudges, planCalls, plannedStarts, reconsiderAt, reminderDelay, RETRY_AFTER_MS, retryAfter, ringPolicy, weekdayOf,
  type AnchorKind, type CallRules, type FocusSession, type FocusStart, type LadderPlan,
} from "./call-rules";
import type { Env } from "../../env";
import type { CallKind } from "../../models";
import {
  actionNotification, chooseRing, decideRing, focusPeriods, freshPlace, handled, nextStep, observeStarts, planNotice, recentStarts,
  requiredNotice, startFor, subjectKey, supportsShortCalls,
  type ContactRecord, type NotStarted, type RingChoice, type RingDecision, type RingResponse, type StartRecord,
} from "./ring-decision";
import { confirmMissed, settleAnswer, slotFor, type MissedCall, type MissedRule, type RingHistory } from "./ring-history";
import { canSend, deferLadder, isAnchor, nextAnchorAt, upcoming, type RingKind, type ScheduledCall } from "./ring-queue";
import type { ScheduleUpdate } from "./schedule-input";
import { logUpstreamStatus } from "../../upstream-log";

const MAX_RING_RECORDS = 10;
const BUSY_KEPT_MS = 86_400_000;
const NUDGE_HISTORY_MS = 48 * 60 * 60_000;
const SYNC_LEAD_MS = 25 * 60_000;
const RECONSIDER_MS = 30 * 60_000;
/** 計画日は夏時間の切り替えでも 25 時間まで。静かな日を頼んだ通話は 2 日ぶん覚えれば、同じ計画日の送り直しを見分けられる。 */
const QUIET_REQUEST_KEPT_MS = 2 * 86_400_000;
const devices = {
  voip: { token: "voipToken", environment: "voipEnvironment", registeredAt: "deviceRegisteredAt", id: "voipDeviceId" },
  push: { token: "pushToken", environment: "pushEnvironment", registeredAt: "pushRegisteredAt" },
};
type Channel = keyof typeof devices;

/** 直近に鳴らそうとした結果。端末のトークンや鍵は含めない。 */
export interface RingRecord {
  at: string;
  kind: RingKind;
  test: boolean;
  outcome: "sent" | "failed" | "no_device" | "skipped";
  decision?: RingDecision;
  decisionSource?: "jev" | "default";
  status: number | null;
  reason: string | null;
}

export interface RingStatus {
  device: boolean;
  deviceRegisteredAt: string | null;
  deviceEnvironment: ApnsEnvironment | null;
  next: { at: string; kind: RingKind; test: boolean } | null;
  morning: string | null;
  evening: string | null;
  last: RingRecord | null;
  rings: RingRecord[];
}

type ApprovedStart = { taskId: string; actionId: string; start: number };
type Withdrawals = { all: boolean; tasks: string[]; actions: string[]; actionTasks?: Record<string, string> };
type DayStarts = {
  date: string; version: number; approved: ApprovedStart[]; withdrawn?: Withdrawals;
  pending: (string | { operation: string; withdrawn: Withdrawals })[];
};
type Agreement = { taskId?: string; start: number };

function excluded(withdrawn: Withdrawals, taskId?: string, actionId?: string) {
  return withdrawn.all || (taskId ? withdrawn.tasks.includes(taskId) : withdrawn.tasks.length > 0)
    || (actionId ? withdrawn.actions.includes(actionId) : withdrawn.actions.some(id =>
      !taskId || !withdrawn.actionTasks?.[id] || withdrawn.actionTasks[id] === taskId));
}

// DB で個別に合意した開始は朝の案から独立。取り下げは予約時にも送信直前にも優先する。
function allowsStart(day: DayStarts, call: ScheduledCall, zone: string, agreements: Agreement[]) {
  const { subject } = call;
  if (subject?.type !== "action" && call.kind !== "nudge") return true;
  const action = subject?.type === "action" ? subject : undefined;
  const start = action ? action.start : call.at - NUDGE_AFTER_MS;
  const date = start === undefined ? call.date : planDateFor(new Date(start).toISOString(), zone);
  if (date !== day.date && call.date !== day.date) return true;
  if (day.pending.some(hold => typeof hold === "string")) return false;
  const blocked = (taskId?: string) => (day.withdrawn && excluded(day.withdrawn, taskId, action?.actionId))
    || day.pending.some(hold => typeof hold !== "string" && excluded(hold.withdrawn, taskId, action?.actionId));
  // 旧形式の保存済み予定は取り下げの区別がつかないので、次の同期までは従来の承認枠だけを使う。
  if ((day.withdrawn || day.pending.length) && start !== undefined && (!action || action.agreed)) {
    return agreements.some(row => (action ? Math.abs(row.start - start) <= 60_000 : row.start === start)
      && (!action || !row.taskId || row.taskId === action.taskId)
      && !blocked(row.taskId ?? action?.taskId));
  }
  if (day.pending.length || blocked(action?.taskId)) return false;
  if (!day.version) return true;
  return !!action && day.approved.some(slot =>
    slot.actionId === action.actionId && slot.taskId === action.taskId && slot.start === start);
}

type Contact = { until: number; updatedAt: number };
type AgreedUpdate = { plan: LadderPlan; taskId?: string; removed?: boolean };
type RingSetting = { onboarded?: boolean; enabled: boolean; updatedAt: number };

type Done = Partial<Record<AnchorKind, string>>;
type QuietRequest = { callId: string; startedAt: number };
type Sync = { at: number; kind: AnchorKind; date: string };
type IntakeSync = { at: number; until: number; since: number; arrived?: boolean };

type Decision = Required<Pick<RingRecord, "decision" | "decisionSource">>;

export function ringRecord(call: ScheduledCall, now: number, result: PushResult | null, decision?: Decision): RingRecord {
  const base = { at: new Date(now).toISOString(), kind: call.kind, test: call.test === true, ...decision };
  if (decision?.decision === "skip") return { ...base, outcome: "skipped", status: null, reason: null };
  if (!result) return { ...base, outcome: "no_device", status: null, reason: null };
  if (result.ok) return { ...base, outcome: "sent", status: 200, reason: null };
  return { ...base, outcome: "failed", status: result.status, reason: result.reason };
}

function targetTask({ subject }: ScheduledCall) {
  return subject?.type === "at_risk" || subject?.type === "action" ? subject.taskId : undefined;
}

function actionRules(rules: CallRules): CallRules {
  if (!rules.agreedPlan || (rules.ladder?.plan && rules.ladder.plan.date >= rules.agreedPlan.date)) return rules;
  return { ...rules, ladder: { ...rules.ladder, plan: rules.agreedPlan } };
}

function usesActionRules(call: ScheduledCall) {
  return call.subject?.type === "action" || call.retry === "notify";
}

function updateAgreements(rules: CallRules, { plan, taskId, removed }: AgreedUpdate) {
  const device = rules.ladder?.plan;
  if (device?.date === plan.date) {
    if (!taskId) return;
    const actionId = plan.blocks[0]?.actionId;
    device.blocks = device.blocks.filter(block => block.taskId !== taskId || (!removed && !block.agreed && block.actionId !== actionId));
    device.blocks.push(...plan.blocks);
    if (removed) device.outlooks = device.outlooks.filter(row => row.taskId !== taskId);
    if (!device.outlooks.some(row => row.taskId === taskId)) device.outlooks.push(...plan.outlooks);
    return;
  }
  const previous = rules.agreedPlan;
  const next = taskId && previous?.date === plan.date ? {
    date: plan.date,
    blocks: [...plan.blocks, ...previous.blocks.filter(block => block.taskId !== taskId)],
    outlooks: [...plan.outlooks, ...previous.outlooks.filter(row => row.taskId !== taskId)],
  } : plan;
  if (next.blocks.length) rules.agreedPlan = next;
  else delete rules.agreedPlan;
}

function isSentNudge(record: RingRecord): boolean {
  return record.kind === "nudge" && !record.test && record.outcome === "sent" && record.decision !== "notify";
}

function shouldRetry(result: PushResult | null): boolean {
  if (!result) return false;
  if (result.ok) return true;
  return !result.unregistered && (
    (result.status === 0 && result.reason === "NetworkError")
    || result.status === 429
    || result.status >= 500
  );
}

function shouldHold(result: PushResult | null): boolean {
  return !!result && !result.ok && (shouldRetry(result) || result.status === 403
    || result.reason === "MissingApnsKey" || result.reason === "InvalidSigningKey");
}

/** voipEnvironment を持たない古い登録は production のトークン。 */
function environmentOf(registration: Map<string, unknown>, channel: Channel): ApnsEnvironment {
  return registration.get(devices[channel].environment) === "sandbox" ? "sandbox" : "production";
}

export function schedulerFor(env: Pick<Env, "CALL_SCHEDULER">, userId: string): DurableObjectStub<CallScheduler> {
  return env.CALL_SCHEDULER.get(env.CALL_SCHEDULER.idFromName(userId));
}

/**
 * 利用者ごとに 1 つ。アプリから受け取った規則（朝夜の時刻・予定の時間帯・声かけの候補）と端末のトークンを持つ。
 */
export class CallScheduler extends DurableObject<Env> {
  private handling?: Promise<void>;
  private legacyInFlight?: ScheduledCall;
  private sending?: string;

  async setDevice(token: string, environment: ApnsEnvironment, channel: Channel = "voip", deviceId?: string): Promise<void> {
    const keys = devices[channel];
    await this.ctx.storage.put({
      [keys.token]: token, [keys.environment]: environment, [keys.registeredAt]: new Date().toISOString(),
      ...(channel === "voip" ? { [devices.voip.id]: deviceId ?? null } : {}),
    });
    if (channel === "push") await this.arm(await this.stored());
  }

  async removeDevice(token: string, channel: Channel = "voip"): Promise<void> {
    const keys = devices[channel];
    await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<string>(keys.token);
      if (current?.toLowerCase() === token.toLowerCase()) await txn.delete(Object.values(keys));
    });
    if (channel === "push") await this.arm(await this.stored());
  }

  async setRules(
    input: ScheduleUpdate,
    consentedAt?: number,
  ): Promise<void> {
    const now = Date.now();
    const { onboarded, ringForCalls, ringUpdatedAt, ...schedule } = input;
    await this.saveRingSetting(ringForCalls === true, ringUpdatedAt ?? 0, onboarded);
    const rules: CallRules = {
      ...schedule,
      busy: input.busy.filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
      avoidCalls: (input.avoidCalls ?? []).filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
    };
    if (rules.aiConsent) {
      const revokedAt = await this.ctx.storage.get<number>("aiRevokedAt");
      if (revokedAt !== undefined && !(consentedAt !== undefined && consentedAt > revokedAt)) rules.aiConsent = false;
    }
    if (!rules.aiConsent) delete rules.place;
    const previous = await this.ctx.storage.get<CallRules>("rules");
    const plan = rules.ladder?.plan;
    const notice = plan && plan.date === planDateFor(new Date(now).toISOString(), rules.timeZone)
      ? planNotice(previous?.ladder?.plan, plan, now, rules.ladder?.intensity) : undefined;
    await this.ctx.storage.put("rules", rules);
    if (!rules.aiConsent) await this.forgetContactPlaces();
    const kept = await this.kept(now);
    if (notice && !kept.some(call => subjectKey(call) === subjectKey(notice))) kept.unshift(notice);
    await this.replan(kept, now);
    await this.notifyIntake();
  }

  private async saveRingSetting(enabled: boolean, updatedAt: number, onboarded?: boolean): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const current = await txn.get<RingSetting>("ringSetting");
      const migrating = current?.onboarded === undefined && onboarded !== undefined;
      if (current && !migrating && (current.updatedAt > updatedAt
        || (current.updatedAt === updatedAt && current.onboarded && !current.enabled && enabled))) return;
      await txn.put("ringSetting", { onboarded: onboarded ?? current?.onboarded ?? enabled, enabled, updatedAt });
    });
  }

  async setRingForCalls(enabled: boolean, updatedAt: number, onboarded?: boolean): Promise<void> {
    await this.saveRingSetting(enabled, updatedAt, onboarded);
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /**
   * 通話で頼まれた静かな日を置く。日付は本人の時間帯の計画日。
   * 同じ通話からは一度しか置かないので、終了の送り直しで、本人が再開した日を静かに戻さない。
   */
  async quietFromCall(callId: string, startedAt: number): Promise<void> {
    const now = Date.now();
    await this.ctx.storage.transaction(async txn => {
      const zone = (await txn.get<CallRules>("rules"))?.timeZone ?? this.env.TIME_ZONE;
      const date = planDateFor(new Date(now).toISOString(), zone);
      if (planDateFor(new Date(startedAt).toISOString(), zone) !== date) return;
      const asked = (await txn.get<QuietRequest[]>("quietRequests") ?? []).filter(row => row.startedAt > now - QUIET_REQUEST_KEPT_MS);
      if (asked.some(row => row.callId === callId)) return;
      await txn.put({ quietPlanDate: date, quietRequests: [...asked, { callId, startedAt }] });
    });
  }

  /** いまも静かな日なら、その日付。通話を始めた計画日と違えば返さない。 */
  async quietDay(startedAt: number): Promise<string | undefined> {
    const [rules, date] = await Promise.all([this.ctx.storage.get<CallRules>("rules"), this.ctx.storage.get<string>("quietPlanDate")]);
    const zone = rules?.timeZone ?? this.env.TIME_ZONE;
    const day = (at: number) => planDateFor(new Date(at).toISOString(), zone);
    return date === day(Date.now()) && date === day(startedAt) ? date : undefined;
  }

  async resumeCalls(): Promise<void> {
    await this.ctx.storage.delete("quietPlanDate");
  }

  async readInbox(checkedAt: number, newest: number): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const previous = await txn.get<number>("inboxReadAt");
      if (previous && previous > checkedAt) return;
      await txn.put("inboxReadAt", checkedAt);
      const sync = await txn.get<IntakeSync>("intakeSync");
      if (!sync || checkedAt < sync.at || checkedAt >= sync.until) return;
      await txn.put("intakeSync", { ...sync, arrived: newest > sync.since && newest <= sync.at });
    });
  }

  async cancelIntakeSync(profileReadAt?: number): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const sync = await txn.get<IntakeSync>("intakeSync");
      if (!sync) return;
      if (profileReadAt !== undefined && profileReadAt < sync.until && sync.arrived === undefined) return;
      await txn.delete("intakeSync");
    });
  }

  private async intakeDate() {
    const [rules, sync, permission, quiet, held] = await Promise.all([
      this.ctx.storage.get<CallRules>("rules"), this.ctx.storage.get<IntakeSync>("intakeSync"), this.permission(),
      this.ctx.storage.get<string>("quietPlanDate"), this.ctx.storage.get<number>("apnsUntil"),
    ]);
    const now = Date.now();
    if (!sync?.arrived || !permission.onboarded || !rules || now >= sync.until || (held && now < held)) return;
    const date = planDateFor(new Date(now).toISOString(), rules.timeZone);
    if ([quiet, rules.ladder?.quietDate].some(day => day === date || day === localDate(now, rules.timeZone))) return;
    if (nextLadderTime(rules, now) === now) return date;
  }

  private async notifyIntake() {
    if (!(await this.ctx.storage.get<IntakeSync>("intakeSync"))?.arrived) return;
    const date = await this.intakeDate();
    if (!date) return;
    const claimed = await this.ctx.storage.transaction(async txn => {
      if ((await txn.get<string>("intakeDay") ?? "") >= date) return false;
      await txn.put("intakeDay", date);
      return true;
    });
    if (!claimed) return;
    const result = await this.deliver("push", device => deliverCallAlert(this.env, device, "intake"), "alert_push",
      async () => await this.intakeDate() === date);
    if (shouldHold(result)) await this.ctx.storage.put("apnsUntil", Date.now() + ringPolicy.outageHold);
  }

  async setQuestion(until: number, updatedAt: number): Promise<void> {
    await this.setContact("contact", until, updatedAt);
  }

  async setTaskContact(pending: boolean, updatedAt: number, update?: AgreedUpdate): Promise<void> {
    if (!pending) return this.setContact("taskContact", 0, updatedAt, update);
    const rules = await this.rules();
    const zone = rules?.timeZone ?? this.env.TIME_ZONE;
    const tomorrow = addDays(planDateFor(new Date(updatedAt).toISOString(), zone), 1);
    let until = planDayStart(tomorrow, zone);
    if (rules && updatedAt + SYNC_LEAD_MS >= until) {
      const morning = placeAnchor(rules, "morning", tomorrow);
      if (morning !== null && until <= morning && morning <= updatedAt + SYNC_LEAD_MS) until = planDayStart(addDays(tomorrow, 1), zone);
    }
    await this.setContact("taskContact", until, updatedAt, update);
  }

  private async setContact(key: "contact" | "taskContact", until: number, updatedAt: number, update?: AgreedUpdate) {
    await this.ctx.storage.transaction(async txn => {
      const current = await txn.get<Contact>(key);
      if (current && (current.updatedAt > updatedAt || (current.updatedAt === updatedAt && current.until === 0))) return;
      await txn.put(key, { until, updatedAt });
      if (update?.taskId || (key === "taskContact" && !until)) await txn.delete("intakeSync");
      if (update) {
        const rules = await txn.get<CallRules>("rules");
        if (rules && !update.taskId) {
          const agreed = await txn.get<number[]>("agreed") ?? [];
          const previous = await txn.get<Agreement[]>("agreedTasks") ?? agreed.map(start => ({ start }));
          const otherDays = previous.filter(row => planDateFor(new Date(row.start).toISOString(), rules.timeZone) !== update.plan.date);
          const agreedTasks = [...otherDays, ...update.plan.blocks.map(({ taskId, start }) => ({ taskId, start }))];
          await txn.put({ agreed: agreedTasks.map(row => row.start), agreedTasks });
        }
        if (rules) {
          updateAgreements(rules, update);
          await txn.put("rules", rules);
        }
      }
      if (key === "taskContact" && !until && current?.until) {
        const question = await txn.get<Contact>("contact");
        if (question && question.updatedAt <= updatedAt) await txn.put("contact", { until: 0, updatedAt });
      }
    });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  private async permission() {
    const [permission, contact, tasks] = await Promise.all([
      this.ctx.storage.get<RingSetting>("ringSetting"), this.ctx.storage.get<Contact>("contact"),
      this.ctx.storage.get<Contact>("taskContact"),
    ]);
    const onboarded = permission?.onboarded ?? permission?.enabled === true;
    const enabled = onboarded && permission?.enabled === true;
    const now = Date.now();
    const until = enabled && contact && contact.until > now ? contact.until : 0;
    const taskUntil = onboarded && tasks && tasks.until > now ? tasks.until : 0;
    return { onboarded, enabled, until, anchorUntil: Math.max(until, taskUntil) };
  }

  // 同時に届いた取り下げはそれぞれ保存が確定するまで保留し、遅い応答で新しい版を戻さない。
  async dayStarts(date: string, version: number, operation: string, approved?: ApprovedStart[], withdrawn?: Withdrawals): Promise<void> {
    if (date !== planDateFor(new Date(Date.now()).toISOString(), this.env.TIME_ZONE)) return;
    await this.ctx.storage.transaction(async txn => {
      const stored = await txn.get<DayStarts>("dayStarts");
      if (stored && stored.date > date) return;
      const day = stored?.date === date ? stored : { date, version: 0, approved: [], pending: [] };
      if (day.version > version) return;
      // 工程 ID のない旧予約ではタスクを照合する。取り下げ後は案から消えるので、保存前の所属を再送時も残す。
      if (withdrawn?.actions.length) {
        const actionTasks = { ...day.withdrawn?.actionTasks, ...withdrawn.actionTasks };
        for (const hold of day.pending) {
          if (typeof hold !== "string") Object.assign(actionTasks, hold.withdrawn.actionTasks);
        }
        withdrawn = { ...withdrawn, actionTasks };
      }
      const other = day.pending.filter(hold => (typeof hold === "string" ? hold : hold.operation) !== operation);
      if (!approved) {
        day.version = version;
        day.pending = [...other, withdrawn ? { operation, withdrawn } : operation];
      } else {
        day.pending = version > day.version ? [] : other;
        day.withdrawn = withdrawn;
        day.version = version;
        day.approved = approved;
      }
      await txn.put("dayStarts", day);
    });
    if (approved) {
      const now = Date.now();
      await this.replan(await this.kept(now), now);
    }
  }

  private async permitted(calls: ScheduledCall[]) {
    const { onboarded, enabled, until, anchorUntil } = await this.permission();
    const day = await this.ctx.storage.get<DayStarts>("dayStarts");
    const agreements = day ? await this.ctx.storage.get<Agreement[]>("agreedTasks")
      ?? (await this.ctx.storage.get<number[]>("agreed") ?? []).map(start => ({ start })) : [];
    return calls.filter(call => {
      if (call.test) return true;
      if (!onboarded || (day && !allowsStart(day, call, this.env.TIME_ZONE, agreements))) return false;
      if (isAnchor(call.kind)) return (enabled || call.retry !== true) && call.at < anchorUntil;
      if (call.subject?.type === "action" && call.subject.taskId) return enabled || call.subject.agreed || call.at < anchorUntil;
      return enabled && (call.subject || call.at < until);
    });
  }

  /** 通話で合意した開始時刻（エポックミリ秒）。DB の planned_at を API が読んで渡す。 */
  async setAgreed(starts: number[], taskIds?: string[]): Promise<void> {
    const agreedTasks = starts.map((start, i) => ({ start, taskId: taskIds?.[i] }));
    await this.ctx.storage.put({ agreed: starts, agreedTasks });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /** 集中を始めた。合意した時刻の電話のうち、これで始めたことになるものを置かない。 */
  async focusStarted(at: number, actionId?: string, plannedMinutes?: number): Promise<void> {
    await this.recordFocus({ at, actionId, plannedMinutes });
  }

  async focusEnded(at: number, actionId: string | undefined, endedAt: number): Promise<void> {
    await this.recordFocus({ at, actionId, endedAt });
  }

  private async recordFocus(update: FocusSession) {
    const now = Date.now();
    const changed = await this.ctx.storage.transaction(async txn => {
      const starts = await txn.get<FocusStart[]>("focusStarts") ?? [];
      const sessions = starts.map((row): FocusSession => typeof row === "number" ? { at: row } : row);
      const sameTime = sessions.filter(row => row.at === update.at);
      const session = sameTime.find(row => row.actionId === update.actionId)
        ?? (sameTime.length === 1 && (!update.actionId || !sameTime[0]?.actionId) ? sameTime[0] : undefined);
      const merged: FocusSession = {
        at: update.at,
        actionId: update.actionId ?? session?.actionId,
        plannedMinutes: update.plannedMinutes ?? session?.plannedMinutes,
        endedAt: update.endedAt ?? session?.endedAt,
        endOnly: update.endedAt !== undefined && (!session || session.endOnly) ? true : undefined,
      };
      if (session && session.actionId === merged.actionId && session.plannedMinutes === merged.plannedMinutes
        && session.endedAt === merged.endedAt && session.endOnly === merged.endOnly) return;
      const recent = sessions.filter(row => row.at > now - BUSY_KEPT_MS
        && !(session && row.at === session.at && row.actionId === session.actionId));
      await txn.put("focusStarts", [...recent, merged]);
      const until = session && focusEnd(session);
      return { earlyEnd: update.endedAt !== undefined && until !== undefined && update.endedAt < until ? update.endedAt : undefined };
    });
    if (!changed) return;
    if (update.endedAt !== undefined) {
      const rules = await this.ctx.storage.get<CallRules>("rules");
      if (!rules || !actionRules(rules).ladder) return;
    }
    await this.replan(await this.kept(now), now, changed);
  }

  private async startRecord(txn: DurableObjectTransaction, actionId: string, at: number) {
    const rules = await txn.get<CallRules>("rules");
    if (!rules) return;
    const date = planDateFor(new Date(at).toISOString(), rules.timeZone);
    const plan = actionRules(rules).ladder?.plan;
    const block = plan?.date === date ? plannedStarts(plan, [], rules.timeZone).find(row => row.actionId === actionId) : undefined;
    const starts = await txn.get<StartRecord[]>("starts") ?? [];
    let entry = startFor(starts, actionId, date, rules.timeZone);
    if (!entry && block) {
      entry = { actionId, at: block.start, started: false };
      starts.push(entry);
    }
    if (entry) return { starts, entry, block };
  }

  async notStarted({ actionId, reason, until, ...input }: NotStarted) {
    const now = Date.now();
    const declinedAt = input.declinedAt ?? now;
    const result = await this.ctx.storage.transaction(async txn => {
      const record = await this.startRecord(txn, actionId, declinedAt);
      if (!record || (!record.block && !record.entry.declined && !record.entry.wait)) return;
      const { starts, entry, block } = record;
      const start = block?.start ?? entry.wait?.start;
      let changed = false;
      if (!entry.declined && until === undefined) {
        entry.declined = true;
        entry.declinedAt = declinedAt;
        entry.taskId = block?.taskId;
        delete entry.wait;
        changed = true;
      } else if (!entry.declined && until !== undefined && start !== undefined
        && (entry.wait?.start !== start || entry.wait.until !== until)) {
        entry.wait = { start, until };
        changed = true;
      }
      if (changed || (reason && !entry.reason)) {
        if (reason) entry.reason ??= reason;
        await txn.put("starts", recentStarts(starts, now));
      }
      return { changed, next: reason ? nextStep[entry.reason ?? reason] : "keep" } as const;
    });
    if (result?.changed) await this.replan(await this.kept(now), now);
    return result?.next;
  }

  async cancelNotStarted(actionId: string): Promise<boolean> {
    const now = Date.now();
    const found = await this.ctx.storage.transaction(async txn => {
      const record = await this.startRecord(txn, actionId, now);
      if (!record || (!record.entry.declined && !record.entry.wait)) return false;
      const { starts, entry } = record;
      delete entry.wait;
      delete entry.declined;
      delete entry.declinedAt;
      delete entry.taskId;
      delete entry.reason;
      if (!entry.started && entry.consultedStart === undefined && now < entry.at + ringPolicy.learning.observeAfter) {
        starts.splice(starts.indexOf(entry), 1);
      }
      await txn.put("starts", starts);
      return true;
    });
    if (found) await this.replan(await this.kept(now), now);
    return found;
  }

  async ringResponse(callId: string, response: RingResponse): Promise<boolean> {
    return this.saveResponse({ callId }, response);
  }

  private async saveResponse(target: { callId: string } | { kind: CallKind; actionId?: string }, response: RingResponse) {
    return this.ctx.storage.transaction(async txn => {
      const contacts = await txn.get<ContactRecord[]>("contacts");
      const now = Date.now();
      const item = contacts?.slice().reverse().find(row => row.mode === "ring" && row.state !== "failed"
        && ("callId" in target ? row.callId === target.callId : row.kind === target.kind && now < row.at + ringPolicy.ringSpan
          && (!target.actionId || row.key.endsWith(`:${target.actionId}`))));
      if (!item) return false;
      const correctMiss = item.response === "missed" && response === "declined";
      if (item.response && !correctMiss) return true;
      item.response = response;
      if (response === "answered") item.answeredAt = now;
      item.state = "accepted";
      await txn.put("contacts", contacts);
      if (!isAnchor(item.kind)) return true;
      const history = await txn.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
      const sending = await txn.get<MissedCall>("delivering");
      if (sending?.at === item.at && sending.kind === item.kind) {
        await txn.delete("delivering");
        history.pending = { ...sending, until: now + ringPolicy.ringSpan };
      }
      if (history.pending?.at === item.at && history.pending.kind === item.kind) {
        if (response !== "answered") history.pending.until = now;
        settleAnswer(history, now, response === "answered" ? history.pending.kind : undefined);
        await txn.put("history", history);
      }
      return true;
    });
  }

  /** サインアウトした端末から、この利用者への着信をすべて外す。 */
  async clear(): Promise<void> {
    this.legacyInFlight = undefined;
    await this.ctx.storage.delete(["rules", "ringSetting", "contact", "taskContact", "done", "calls", "generation", "agreed", "agreedTasks", "focusStarts",
      "sync", "syncAttempt", "syncDone", "inboxReadAt", "intakeSync", "delivering", "contacts", "starts", "apnsUntil", "jevUntil", "quietPlanDate",
      ...Object.values(devices.voip), ...Object.values(devices.push)]);
    const history = await this.ctx.storage.get<RingHistory>("history");
    if (history) {
      delete history.pending;
      delete history.missed;
      await this.ctx.storage.put("history", history);
    }
    await this.ctx.storage.deleteAlarm();
  }

  async revokeAIConsent(at = Date.now()): Promise<void> {
    const previous = await this.ctx.storage.get<number>("aiRevokedAt");
    await this.ctx.storage.put("aiRevokedAt", Math.max(previous ?? 0, at));
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if (rules) {
      delete rules.place;
      await this.ctx.storage.put("rules", { ...rules, aiConsent: false });
    }
    await this.forgetContactPlaces();
  }

  private async forgetContactPlaces() {
    await this.ctx.storage.transaction(async txn => {
      const contacts = await txn.get<ContactRecord[]>("contacts");
      if (!contacts?.some(contact => contact.place)) return;
      for (const contact of contacts) delete contact.place;
      await txn.put("contacts", contacts);
    });
  }

  /** 鳴らし直しを取り消し、質問する未応答を一つの通話にだけ渡す。 */
  async answered(kind: CallKind, subject?: { actionId: string }): Promise<MissedCall | undefined> {
    const actionId = kind === "nudge" ? subject?.actionId : undefined;
    if (kind !== "manual") await this.saveResponse({ kind, actionId }, "answered");
    if (actionId) {
      const now = Date.now();
      const changed = await this.ctx.storage.transaction(async txn => {
        const record = await this.startRecord(txn, actionId, now);
        if (!record?.block || record.entry.consultedStart === record.block.start) return false;
        record.entry.consultedStart = record.block.start;
        await txn.put("starts", recentStarts(record.starts, now));
        return true;
      });
      if (changed) await this.replan(await this.kept(now), now);
    }
    const missed = await this.ctx.storage.transaction(async (txn) => {
      const sending = await txn.get<MissedCall>("delivering");
      const saved = await txn.get<RingHistory>("history");
      if (!saved?.pending && !saved?.missed && sending?.kind !== kind) return;
      const history: RingHistory = saved ?? { slots: {}, morningShifts: {} };
      if (sending?.kind === kind) {
        await txn.delete("delivering");
        history.pending = { ...sending, until: Date.now() + ringPolicy.ringSpan };
      }
      settleAnswer(history, Date.now(), kind === "morning" || kind === "evening" ? kind : undefined);
      const question = kind === "nudge" ? undefined : history.missed;
      if (question) delete history.missed;
      await txn.put("history", history);
      return question;
    });
    if (kind === "morning" || kind === "evening" || missed) {
      const now = Date.now();
      await this.save((await this.stored()).filter((call) =>
        !call.retry || (call.kind !== kind && !(call.kind === missed?.kind && call.at <= now))));
    }
    return missed;
  }

  async restoreUnasked(question: MissedCall): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const history = await txn.get<RingHistory>("history");
      if (!history || !await txn.get<CallRules>("rules") || (history.missed && history.missed.at >= question.at)) return;
      history.missed = question;
      settleAnswer(history, Date.now());
      await txn.put("history", history);
    });
  }

  async applyMissed(rule: MissedRule, profile?: Pick<CallRules, "wakeMinutes" | "eveningMinutes">): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const history = await txn.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
      const rules = await txn.get<CallRules>("rules");
      confirmMissed(history, rule, {
        wakeMinutesByWeekday: rules?.wakeMinutesByWeekday,
        wakeMinutes: profile?.wakeMinutes ?? rules?.wakeMinutes,
        eveningMinutes: profile ? profile.eveningMinutes : rules?.eveningMinutes ?? null,
      });
      await txn.put("history", history);
    });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  private async history(): Promise<RingHistory> {
    return await this.ctx.storage.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
  }

  private async rules(): Promise<CallRules | undefined> {
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if (!rules) return;
    const { morningShifts, eveningShifts } = await this.history();
    return { ...rules, morningShifts, eveningShifts };
  }

  /** いまから afterSeconds 秒後に 1 回鳴らす。予定の着信と同じ経路（アラーム → APNs）を通る。 */
  async ringTest(afterSeconds: number): Promise<string> {
    const at = Date.now() + afterSeconds * 1000;
    await this.save([...(await this.stored()), { at, kind: "checkin", test: true }]);
    return new Date(at).toISOString();
  }

  async scheduled() {
    return (await this.stored()).map(({ at, kind, test }) => ({
      at: new Date(at).toISOString(), kind: test ? "test" : kind,
    }));
  }

  async status(): Promise<RingStatus> {
    const calls = upcoming(await this.stored(), Date.now());
    const next = calls[0];
    const registration = await this.ctx.storage.get<string>(Object.values(devices.voip));
    const device = registration.has("voipToken");
    const newestFirst = (await this.storedRings()).slice().reverse();
    return {
      device,
      deviceRegisteredAt: device ? registration.get("deviceRegisteredAt") ?? null : null,
      deviceEnvironment: device ? environmentOf(registration, "voip") : null,
      next: next ? { at: new Date(next.at).toISOString(), kind: next.kind, test: next.test === true } : null,
      morning: nextAnchorAt(calls, "morning"),
      evening: nextAnchorAt(calls, "evening"),
      last: newestFirst[0] ?? null,
      rings: newestFirst,
    };
  }

  override async alarm(): Promise<void> {
    this.handling ??= this.handleAlarm().finally(() => {
      this.legacyInFlight = undefined;
      this.sending = undefined;
      this.handling = undefined;
    });
    return this.handling;
  }

  private async policy(call: ScheduledCall, rules: CallRules | undefined, now: number, sending?: string): Promise<RingChoice> {
    if (!canSend(call, rules, now)) return "skip";
    if (call.test) return "ring";
    const [quietPlanDate, starts, permission, held] = await Promise.all([
      this.ctx.storage.get<string>("quietPlanDate"), this.ctx.storage.get<StartRecord[]>("starts"),
      this.permission(), this.ctx.storage.get<number>("apnsUntil"),
    ]);
    if (!permission.onboarded) return "skip";
    if (rules && usesActionRules(call)) rules = actionRules(rules);
    if (!permission.enabled) {
      if (!rules || call.retry === true) return "skip";
      const date = planDateFor(new Date(now).toISOString(), rules.timeZone);
      const quiet = [quietPlanDate, rules.ladder?.quietDate].some(day => day === date || day === localDate(now, rules.timeZone));
      if (quiet) return "skip";
      if (isAnchor(call.kind)) {
        if (call.retry === "notify" && rules.ladder && nextLadderTime(rules, now, call.kind) !== now) return "skip";
        return now >= permission.anchorUntil || (held && now < held) ? "skip" : "notify";
      }
      if (call.subject?.type !== "action" || !call.subject.taskId || !rules.ladder) return "skip";
    }
    if (!rules) return quietPlanDate === planDateFor(new Date(now).toISOString(), this.env.TIME_ZONE) ? "notify" : "ring";
    if (!rules.ladder) {
      const contacts = freshPlace(rules, now) ? await this.ctx.storage.get<ContactRecord[]>("contacts") : undefined;
      return decideRing(rules, call, contacts ?? [], starts ?? [], now, undefined, { quietPlanDate });
    }
    const [contacts, registration, focus] = await Promise.all([
      this.ctx.storage.get<ContactRecord[]>("contacts"),
      this.ctx.storage.get<string>([devices.voip.id, devices.voip.token, devices.push.token]),
      this.ctx.storage.get<FocusStart[]>("focusStarts"),
    ]);
    if (call.retry === true) return "skip";
    if (held && now < held && call.retry !== "notify") {
      return requiredNotice(call.subject, rules.ladder.plan) ? { notifyAt: held } : "skip";
    }
    const prior = contacts?.filter(item => item.callId !== sending || item.state !== "sending") ?? [];
    if (!permission.enabled) return registration.has(devices.push.token)
      ? actionNotification(rules, call, prior, starts ?? [], now, focus ?? []) : "skip";
    const choice = decideRing(rules, call, prior, starts ?? [], now, registration.get(devices.voip.id), {
      quietPlanDate, focus, notifyOnly: call.notifyOnly || call.retry === "notify" || !registration.has(devices.voip.token),
    });
    return choice !== "ring" && !registration.has(devices.push.token) ? "skip" : choice;
  }

  private async handleAlarm(): Promise<void> {
    const now = Date.now();
    const sync = await this.takeSync(now);
    const calls = upcoming(await this.stored(), now);
    const rules = await this.rules();
    const reminders = rules && actionRules(rules);
    const sentNudges = await this.sentNudges(now);
    const due = calls.filter((call) => call.at <= now
      && (call.kind !== "nudge" || call.test || call.subject || canNudge(this.nudgeRules(rules), now, sentNudges)));
    const latestAt = due.at(-1)?.at;
    const waiting = (item: ScheduledCall) => item.at === latestAt || requiredNotice(item.subject, reminders?.ladder?.plan);
    const lateRetries = reminders?.ladder ? due.filter(item => item.retry === "notify" && !waiting(item)) : [];
    const simultaneous = [...due.filter(waiting), ...lateRetries];
    const extras: ScheduledCall[] = [];
    let call = simultaneous.shift();
    if (!rules?.ladder && !call?.test && !call?.subject) this.legacyInFlight = call;
    let initial = call ? await this.policy(call, rules, now) : "skip";
    // 先頭を見送るときも後へ回すときも、同じ時刻に重なった残りはそれぞれの条件で決める。
    while (call && reminders?.ladder && (typeof initial === "object" || initial === "skip")) {
      extras.push(...deferLadder(reminders, [call], typeof initial === "object" ? initial.notifyAt : now, now,
        typeof initial === "object" || call.retry === "notify"));
      const next = simultaneous.shift();
      if (!next) break;
      call = next;
      initial = await this.policy(call, rules, now);
    }
    const policy = typeof initial === "string" ? initial : "skip";
    const history = await this.history();
    if (history.pending || history.missed) {
      if (call?.retry && history.pending?.kind === call.kind && policy === "ring") {
        history.pending.until = now + ringPolicy.ringSpan;
      }
      settleAnswer(history, now);
      await this.ctx.storage.put("history", history);
    }
    let ladder = call && usesActionRules(call) ? reminders?.ladder : rules?.ladder;
    let decision: Decision | undefined = (ladder && !call?.test) || policy === "notify"
      ? { decision: policy, decisionSource: "default" } : undefined;
    if (policy === "ring" && call && !call.test && !call.retry && isAnchor(call.kind) && call.date && rules) {
      const slot = slotFor(history, call.kind, weekdayOf(call.date));
      const choice = await chooseRing(this.env, rules, call.kind, call.date, now, slot.answers, slot.feedback?.reason)
        .catch(() => undefined);
      const latest = await this.rules();
      if (!latest) return;
      const ready = Date.now();
      const stillDue = call.reconsiderFrom === undefined ? placeAnchor(latest, call.kind, call.date) === call.at
        : reconsiderAt(latest, call.date, ready) === ready;
      const current = stillDue && canSend(call, latest, ready) ? await this.reservation(call, ready) : undefined;
      const allowed = current ? await this.policy(current, latest, ready) : "skip";
      if (!current || allowed === "skip" || typeof allowed !== "string") {
        await this.replan(await this.kept(now, call), now);
        return;
      }
      call = current;
      ladder = latest.ladder;
      const action = allowed === "ring" && latest.aiConsent ? choice : undefined;
      decision = {
        decision: action === "skip" && call.reconsiderFrom !== undefined ? "notify" : action ?? allowed,
        decisionSource: action ? "jev" : "default",
      };
    }
    if (call && policy !== "skip") {
      const sentAt = Date.now();
      const extra = await this.dispatch(call, decision, sentNudges, ladder);
      if (extra) extras.push(extra);
      if (reminders?.ladder && simultaneous.length) {
        extras.push(...deferLadder(reminders, simultaneous, sentAt + ringPolicy.spacing, now, true));
      }
    }
    this.legacyInFlight = undefined;
    if (rules && !await this.ctx.storage.get<CallRules>("rules")) return;
    const kept = (await this.kept(now, call)).filter((other) => other.at > now);
    await this.replan([...kept, ...extras], now, { due });
    if (!call) await this.notifyIntake();
    if (sync) {
      const result = await this.deliver("push", (device) => deliverBackgroundPush(this.env, device), "background_push",
        async () => (await this.permission()).onboarded && (await this.ctx.storage.get<number>("apnsUntil") ?? 0) <= Date.now());
      if (!await this.ctx.storage.get("rules")) return;
      if (result?.ok) {
        await this.confirmDelivery("syncDone", sync.kind, sync.date);
        const since = await this.ctx.storage.get<number>("inboxReadAt");
        if (since && since < now) await this.ctx.storage.put("intakeSync", { since, at: now, until: sync.at + SYNC_LEAD_MS });
      }
    }
  }

  private async confirmDelivery(key: "done" | "syncDone", kind: AnchorKind, date: string) {
    const done = await this.ctx.storage.get<Done>(key) ?? {};
    if (date > (done[kind] ?? "")) await this.ctx.storage.put(key, { ...done, [kind]: date });
  }

  private async reservation(call: ScheduledCall, now: number) {
    return upcoming(await this.stored(), now).find(other => other.at === call.at && other.at <= now
      && other.kind === call.kind && other.date === call.date && other.test === call.test && other.retry === call.retry
      && subjectKey(other) === subjectKey(call));
  }

  private async current(call: ScheduledCall, channel: Channel, contact?: ContactRecord) {
    const now = Date.now();
    if (!call.test) {
      const ready = await this.policy(call, await this.rules(), now, contact?.callId);
      if (typeof ready !== "string" || ready === "skip" || (ready === "notify" && channel === "voip")) return false;
    }
    const reserved = await this.reservation(call, now);
    return !!reserved && targetTask(reserved) === targetTask(call);
  }

  private async recordContact(contact: ContactRecord, result?: PushResult | null) {
    await this.ctx.storage.transaction(async txn => {
      const contacts = await txn.get<ContactRecord[]>("contacts") ?? [];
      if (result === undefined) {
        const place = contact.mode === "ring" && freshPlace(await txn.get<CallRules>("rules"), contact.at);
        const { history, maxRecords } = ringPolicy.learning;
        const recent = contacts.filter(item => item.at > contact.at - history);
        if (recent.length >= maxRecords) {
          const expendable = recent.findIndex(item => item.mode === "notify" || item.state === "failed");
          recent.splice(Math.max(0, expendable), 1);
        }
        await txn.put("contacts", [...recent, place ? { ...contact, place } : contact]);
        return;
      }
      const item = contacts.find(row => row.callId === contact.callId);
      if (!item) return;
      if (result?.ok || item.response) item.state = "accepted";
      else if (result && result.reason === "Cancelled") {
        await txn.put("contacts", contacts.filter(row => row !== item));
        return;
      } else {
        item.state = result?.reason === "NetworkError" ? "uncertain" : "failed";
        if (item.state === "failed") delete item.place;
        if (shouldHold(result)) await txn.put("apnsUntil", Date.now() + ringPolicy.outageHold);
      }
      await txn.put("contacts", contacts);
    });
  }

  private async dispatch(call: ScheduledCall, decision: Decision | undefined, sentNudges: number[], ladder: CallRules["ladder"]): Promise<ScheduledCall | undefined> {
    const now = Date.now();
    const { kind, date, subject } = call;
    const anchor = isAnchor(kind) && date && !call.test ? { kind, weekday: weekdayOf(date), at: now } : undefined;
    const ring = !decision || decision.decision === "ring";
    let result: PushResult | null = null;
    const permission = await this.permission();
    const until = call.test || (subject && permission.onboarded) ? Infinity : anchor ? permission.anchorUntil : permission.until;
    if (until <= now || (ring && !call.test && !permission.enabled)) return;
    const callId = crypto.randomUUID();
    const track = ladder || !permission.enabled || (ring && await this.ctx.storage.get<CallRules>("rules"));
    const contact: ContactRecord | undefined = track && !call.test && decision?.decision !== "skip"
      ? { key: subjectKey(call, ladder?.plan?.date), at: now, kind, mode: ring ? "ring" : "notify", state: "sending", callId } : undefined;
    if (contact) await this.recordContact(contact);
    this.sending = contact?.callId;
    if (ring) {
      if (anchor) await this.ctx.storage.put("delivering", call.retry ? (await this.history()).pending ?? anchor : anchor);
      result = await this.deliver("voip", (device, deviceId) => {
        const short = supportsShortCalls(ladder, deviceId) && subject?.type !== "on_track" ? subject : undefined;
        return deliverVoipPush(this.env, device, {
          callId, kind: subject?.type === "before_event" ? "before_event" : kind,
          expiresAt: new Date(Math.min(until, now + ringPolicy.ringSpan, subject?.type === "action" ? subject.dueAt : Infinity)).toISOString(),
          shortCallKind: short?.type,
          actionId: short?.type === "action" ? short.actionId : undefined,
          taskId: short?.type === "at_risk" ? short.taskId : undefined,
        });
      }, "voip_push", () => this.current(call, "voip", contact));
    } else if (decision.decision === "notify") {
      const alert = subject?.type === "action" && subject.taskId
        ? { callKind: "nudge" as const, actionId: subject.actionId, taskId: subject.taskId }
        : subject && subject.type !== "action" ? subject.type : kind;
      result = await this.deliver("push", (device) => deliverCallAlert(this.env, device, alert), "alert_push",
        () => this.current(call, "push", contact));
    }
    this.sending = undefined;
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if ((anchor || contact) && !rules) return;
    if (contact) await this.recordContact(contact, result);
    if (result && !result.ok && result.reason === "Cancelled") {
      if (anchor) await this.ctx.storage.delete("delivering");
      if (ladder || (ring && await this.policy(call, rules, Date.now()) === "notify")) {
        return this.reservation(call, Date.now());
      }
      return;
    }
    const rings = await this.storedRings();
    const record = ringRecord(call, now, result, decision);
    if (isSentNudge(record)) sentNudges.push(now);
    await this.ctx.storage.put({ rings: [...rings, record].slice(-MAX_RING_RECORDS), sentNudges });
    if (!anchor) {
      if (!rules || !ladder || !result || result.ok || !requiredNotice(subject, ladder.plan)) return;
      const held = await this.ctx.storage.get<number>("apnsUntil");
      return held === undefined ? undefined : deferLadder(actionRules(rules), [call], held, now, true)[0];
    }
    if (result?.ok && date) await this.confirmDelivery("done", anchor.kind, date);
    if (decision?.decision === "skip") return { ...call, reconsiderFrom: now + RECONSIDER_MS };
    if (ring && !await this.ctx.storage.delete("delivering")) return;
    if (ladder && !call.retry && result && !result.ok
      && (ring ? shouldRetry(result) || result.status === 403 : result.status >= 500)) {
      const at = retryAfter(rules, now, kind === "evening" ? date : undefined);
      return at === null ? undefined : { at, kind, date, retry: "notify" };
    }
    if (!ring) return;
    const retryAt = !ladder && !call.retry && shouldRetry(result) ? retryAfter(rules, now, kind === "evening" ? date : undefined) : null;
    if (result?.ok) {
      const history = await this.history();
      const until = ladder || call.retry ? now + ringPolicy.ringSpan
        : now + RETRY_AFTER_MS + (retryAt === null ? 0 : ringPolicy.ringSpan);
      history.pending = { ...(call.retry ? history.pending ?? anchor : anchor), until };
      await this.ctx.storage.put("history", history);
    }
    return retryAt === null ? undefined : { at: retryAt, kind, date, retry: true };
  }

  /** 送信中に再登録された端末を消したり、宛先を書き戻したりしない。 */
  private async deliver(
    channel: Channel, send: (device: PushDevice, deviceId?: string) => Promise<Delivery>, resource: "voip_push" | "background_push" | "alert_push",
    permitted: () => Promise<boolean>,
  ): Promise<PushResult | null> {
    const keys = devices[channel];
    const names = Object.values(keys);
    const registration = await this.ctx.storage.get<string>(names);
    const token = registration.get(keys.token);
    if (!token) return null;
    const environment = environmentOf(registration, channel);
    let delivery: Delivery;
    try {
      const canSend = async () => {
        const current = await this.ctx.storage.get<string>(names);
        return names.every(name => current.get(name) === registration.get(name)) && permitted();
      };
      delivery = await send({ token, environment, canSend }, registration.get(devices.voip.id));
    } catch {
      logUpstreamStatus("APNs", resource, 0);
      return { ok: false, status: 0, reason: "NetworkError", unregistered: false };
    }
    const { result } = delivery;
    if (result.ok ? delivery.environment !== environment : result.unregistered) {
      const current = await this.ctx.storage.get<string>(names);
      if (names.every((name) => current.get(name) === registration.get(name))) {
        if (result.ok) await this.ctx.storage.put(keys.environment, delivery.environment);
        else await this.ctx.storage.delete(names);
      }
    }
    return result;
  }

  private async syncAttempts() {
    return await this.ctx.storage.get<Done>("syncAttempt") ?? await this.ctx.storage.get<Done>("syncDone") ?? {};
  }

  private async takeSync(now: number): Promise<Sync | undefined> {
    const sync = await this.ctx.storage.get<Sync>("sync");
    if (!sync || sync.at > now || sync.at + SYNC_LEAD_MS <= now) return;
    const attempted = await this.syncAttempts();
    if (sync.date <= (attempted[sync.kind] ?? "")) return;
    await this.ctx.storage.put("syncAttempt", { ...attempted, [sync.kind]: sync.date });
    return sync;
  }

  /** 試しの着信と鳴らし直しは残し、朝・夜・声かけは規則から、合意した時刻の電話は合意と集中の記録から置き直す。 */
  private async replan(
    kept: ScheduledCall[], now: number, { earlyEnd, due = [] }: { earlyEnd?: number; due?: ScheduledCall[] } = {},
  ): Promise<void> {
    const permission = await this.permission();
    if (!permission.onboarded) return this.save(kept.filter(call => call.test));
    const rules = await this.rules();
    const reminders = rules && actionRules(rules);
    const focusStarts = (await this.ctx.storage.get<FocusStart[]>("focusStarts")) ?? [];
    const plan = reminders?.ladder?.plan;
    const starts = rules && plan ? observeStarts(plan, await this.ctx.storage.get<StartRecord[]>("starts") ?? [],
      focusStarts, now, rules.timeZone) : [];
    if (starts.length) await this.ctx.storage.put("starts", starts);
    const periods = focusPeriods(starts, focusStarts);
    const nudgeRules = this.nudgeRules(reminders);
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    const agreed = (await this.ctx.storage.get<number[]>("agreed")) ?? [];
    const pendingAt = kept.filter(call => call.at <= now && !call.test
      && (call.subject?.type === "action" || call.subject?.type === "before_event"
        || (!rules?.ladder && call.kind === "checkin" && !call.subject))).at(-1)?.at;
    const held = due.filter(call => {
      const { subject } = call;
      if (!reminders?.ladder || !periods.length) return false;
      if (subject?.type !== "at_risk" && !(subject?.type === "action" && call.notifyOnly)) return false;
      const deadline = subject.type === "action" && requiredNotice(subject, plan) ? subject.dueAt : undefined;
      return focusReminder(call.at, periods, reminderDelay(reminders, subject), deadline).at > now
        && !kept.some(item => subjectKey(item) === subjectKey(call));
    });
    const pending = [...kept, ...held];
    if (reminders?.ladder && !this.handling) {
      for (const [index, call] of pending.entries()) {
        if (call.at > now || !requiredNotice(call.subject, plan)) continue;
        const choice = await this.policy(call, rules, now);
        if (typeof choice === "string") continue;
        const [later] = deferLadder(reminders, [call], choice.notifyAt, now, true);
        if (later) pending[index] = later;
      }
    }
    const remaining = pending.flatMap((call) => {
      if (call.test) return [call];
      if (call.subject?.type === "action" || call.subject?.type === "before_event") return [];
      if (call.subject?.type === "on_track") return plan?.date === call.subject.date && plan.outlooks.length
        && plan.outlooks.every(row => row.outlook === "ok") ? [call] : [];
      if (call.subject?.type === "at_risk") {
        const { subject } = call;
        if (plan?.date !== subject.date) return [];
        const risks = plan.outlooks.filter(isAtRisk);
        if (!risks.length) return [];
        if (!risks.some(row => row.taskId === subject.taskId)) delete subject.taskId;
        const delay = reminderDelay(nudgeRules, subject);
        return [{ ...call, ...deferForFocus(call.focusDeferredFrom ?? call.at, periods, delay, { now, pending: call }) }];
      }
      if (!isAnchor(call.kind)) return [];
      if (call.retry === true && rules?.ladder) return [];
      if (call.retry === "notify" && !reminders?.ladder && permission.enabled) return [];
      if (!rules || (call.kind === "morning" ? rules.morningMinutes : rules.eveningMinutes) === null) return [];
      if (call.retry !== true && call.date && call.date <= (done[call.kind] ?? "")) return [];
      if (call.reconsiderFrom !== undefined && call.date) {
        const at = reconsiderAt(rules, call.date, Math.max(now, call.reconsiderFrom));
        if (call.at <= now && at === now) return [call];
        return at === null ? [] : [{ ...call, at }];
      }
      if (!call.retry && call.date) {
        const { kind, date, at } = call;
        return placeAnchor(rules, kind, date) === at ? [{ kind, date, at }] : [];
      }
      if (rules.ladder || (call.retry === "notify" && reminders?.ladder)) return [call];
      return canRetry(rules, call.at, call.kind === "evening" ? call.date : undefined) ? [call] : [];
    });
    const legacyStarts = plan ? [] : focusStarts.filter(row => typeof row === "number" || !row.endOnly).map(focusTime);
    const waits = starts.flatMap(({ actionId, wait }) => wait ? [{ actionId, ...wait }] : []);
    const nudges = placeNudges(nudgeRules, agreed, legacyStarts, now,
      await this.sentNudges(now), { periods, pending, waits, earlyEnd });
    // 送信中の連絡は、まだ済んだものに数えない。数えると予約が消え、別環境への再送が取り消される。
    const contacts = reminders?.ladder
      ? (await this.ctx.storage.get<ContactRecord[]>("contacts") ?? []).filter(item => item.callId !== this.sending) : [];
    const calls: ScheduledCall[] = [...remaining, ...(rules ? planCalls(rules, now, done, pendingAt) : []), ...nudges];
    await this.save(calls.filter(call => {
      if (call.test) return true;
      if (!rules?.ladder && !call.subject) {
        return call.retry === true || !remaining.some(other => other.retry === true && other.kind === call.kind && other.date === call.date);
      }
      return call.at === pendingAt || (isAnchor(call.kind) && call.at <= now) || !reminders || !handled(reminders, call, contacts, starts);
    }));
  }

  private nudgeRules(rules: CallRules | undefined) {
    return rules ?? { timeZone: this.env.TIME_ZONE, busy: [] };
  }

  private async sentNudges(now: number): Promise<number[]> {
    const times = await this.ctx.storage.get<number[]>("sentNudges")
      ?? (await this.storedRings()).filter(isSentNudge).map((record) => Date.parse(record.at));
    return times.filter((at) => at > now - NUDGE_HISTORY_MS);
  }

  private async kept(now: number, handled?: ScheduledCall): Promise<ScheduledCall[]> {
    const calls = await this.stored();
    if (!handled && this.legacyInFlight) calls.push(this.legacyInFlight);
    return upcoming(calls, now).filter((call) => {
      if (call.test || call.retry) return true;
      if (!handled && this.handling && call.at <= now) return true;
      if (call.subject?.type === "action" && (requiredNotice(call.subject) || call.notifyOnly || call.focusDeferredFrom !== undefined)) return true;
      if (call.subject?.type === "on_track" || call.subject?.type === "at_risk") return call.generation !== handled?.generation;
      if (call.reconsiderFrom === undefined) return false;
      // 判断の途中で同期が入ると、同じ見直しでも予約時刻は変わりうる。
      return handled?.kind !== call.kind || handled.date !== call.date || handled.reconsiderFrom !== call.reconsiderFrom;
    });
  }

  private async stored(): Promise<ScheduledCall[]> {
    const calls = await this.ctx.storage.get<ScheduledCall[]>("calls") ?? [];
    return this.permitted(calls);
  }

  private async storedRings(): Promise<RingRecord[]> {
    const rings = await this.ctx.storage.get<RingRecord[]>("rings");
    if (rings) return rings;
    const last = await this.ctx.storage.get<RingRecord>("lastRing");
    return last ? [last] : [];
  }

  private async save(calls: ScheduledCall[]): Promise<void> {
    const next = upcoming(await this.permitted(calls), Date.now());
    await this.ctx.storage.transaction(async txn => {
      let generation = await txn.get<number>("generation") ?? 0;
      const scheduled = next.map(call => ({ ...call, generation: call.generation ?? ++generation }));
      await txn.put({ calls: scheduled, generation });
    });
    await this.arm(next);
  }

  private async arm(calls: ScheduledCall[]): Promise<void> {
    const now = Date.now();
    const next = calls[0]?.at;
    let sync: Sync | undefined;
    let intakeAt = Infinity;
    const rules = await this.rules();
    const permission = await this.permission();
    if (rules && permission.onboarded && await this.ctx.storage.get<string>(devices.push.token)) {
      const intake = await this.ctx.storage.get<IntakeSync>("intakeSync");
      if (intake?.arrived && now < intake.until) {
        const at = nextLadderTime(rules, now);
        if (at !== undefined && now < at && at < intake.until) intakeAt = at;
      }
      const attempted = await this.syncAttempts();
      const pending = await this.ctx.storage.get<Sync>("sync");
      // 音の鳴らない同期は、着信の許可や用件が無くても、朝と夜の前に計画を読み直すために送る。
      const rung = (await this.ctx.storage.get<Done>("done")) ?? {};
      for (const { at, kind, date } of planCalls(rules, now, rung)) {
        if (!isAnchor(kind) || !date || date <= (attempted[kind] ?? "") || at <= now) continue;
        const syncAt = at - SYNC_LEAD_MS;
        // 別の着信の送信中に時刻を過ぎた同期も、元の予約が続いていれば残す。
        const scheduled = pending?.kind === kind && pending.date === date && pending.at === syncAt;
        if (syncAt < now && !scheduled) continue;
        sync = { at: syncAt, kind, date };
        break;
      }
    }
    if (sync) await this.ctx.storage.put("sync", sync);
    else await this.ctx.storage.delete("sync");
    const deadline = (await this.ctx.storage.get<RingHistory>("history"))?.pending?.until;
    let observation = Infinity;
    const plan = rules && actionRules(rules).ladder?.plan;
    if (rules && plan && permission.enabled) {
      const starts = await this.ctx.storage.get<StartRecord[]>("starts") ?? [];
      const recorded = new Set(starts.filter(row => planDateFor(new Date(row.at).toISOString(), rules.timeZone) === plan.date)
        .map(row => row.actionId));
      const pending = plannedStarts(plan, [], rules.timeZone)
        .find(row => !recorded.has(row.actionId) && row.start + ringPolicy.learning.observeAfter > now);
      if (pending) observation = pending.start + ringPolicy.learning.observeAfter;
    }
    const alarm = Math.min(next ?? Infinity, sync?.at ?? Infinity, deadline ?? Infinity, observation, intakeAt);
    if (Number.isFinite(alarm)) await this.ctx.storage.setAlarm(Math.max(alarm, now + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
