import type { EngineInput } from "@felsmata/rhythm";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { AIConsentVersion } from "../../ai/ai-consent";
import { recordRequest, sealTools, type ToolSession, type ToolSource } from "../brief/tool-session";
import type { ToolRequest } from "../brief/tools";
import type { ToolResponse } from "./call-brain-answer";
import { confirmedProposals, heardHistory, type GeneratedTurn } from "./call-brain-history";
import type { CheckedEffect } from "./call-brain-plan";
import { providerConfig, type ChatLine } from "./call-brain-provider";
import { currentPlanTime, turnContext, type CallSession, type PreparedCall, type TurnContext } from "./call-brain-session";
import { shortRemaining } from "./call-brain-short";
import type { CallToolState } from "./call-brain-tools";
import { randomConnectorCode } from "../../connectors/connector";
import { MINUTE } from "../../planning/day-projection";
import type { Env } from "../../env";
import { withinDeadline } from "../../http";
import type { NotStarted } from "../scheduling/ring-decision";
import { schedulerFor } from "../scheduling/scheduler";
import { runTool } from "../../mcp/tool-run";

export const callBrainToken = z.string().regex(/^[0-9a-f]{64}$/u);
export interface VerifiedNote {
  candidateId: string;
  effect: CheckedEffect;
  updated?: string;
  needsConfirmation?: true;
}

export function sharedSecret(env: Env) {
  const secret = env.CALL_BRAIN_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : undefined;
}

export function callAgent(env: Env, supported: boolean, short: boolean, consent?: AIConsentVersion) {
  const current = { agent: env.ELEVENLABS_AGENT_ID, custom: false };
  if (!supported) return current;
  const summary = env.ELEVENLABS_SUMMARY_AGENT_ID?.trim();
  const normal = env.ELEVENLABS_CALL_BRAIN_AGENT_ID?.trim();
  const brief = env.ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID?.trim();
  if (summary && (summary === normal || summary === brief)) return current;
  const agent = normal === brief ? undefined : short ? brief : normal;
  if (agent && agent !== current.agent && agent !== summary && consent && env.CALL_BRAIN && sharedSecret(env) && providerConfig(env, consent)) {
    return { agent, custom: true };
  }
  return summary ? { agent: summary, custom: false } : current;
}

export function brainFor(env: Env, token: string) {
  return env.CALL_BRAIN?.get(env.CALL_BRAIN.idFromName(token));
}

export async function startBrain(env: Env, userId: string, callId: string, prepared: PreparedCall, source?: ToolSource) {
  if (!env.CALL_BRAIN) return;
  const token = randomConnectorCode();
  const brain = brainFor(env, token);
  if (!brain) return;
  const startedAt = Date.now();
  const short = prepared.short && !(source && prepared.consultation);
  const expiresAt = startedAt + (short ? 3 : 15) * MINUTE;
  const started = await withinDeadline(1800, async signal => {
    const tools = source && await sealTools(token, callId, source);
    signal.throwIfAborted();
    const context = tools ? { kind: prepared.kind, short: prepared.short, summary: "", opening: "", known: [], tasks: [] } : prepared;
    return brain.start({ ...context, userId, callId, startedAt, expiresAt }, tools);
  });
  return started ? token : undefined;
}

export type StoredCall = Pick<CallSession, "userId" | "callId"> & { context: TurnContext; tools?: ToolSession };
type ReviewSession = Pick<CallSession, "userId" | "callId"> & {
  finishBy: number;
  tasks: Pick<CallSession["tasks"][number], "id" | "updated">[];
  declined?: Required<Pick<NotStarted, "actionId" | "declinedAt">>;
};
const FINISH_WINDOW = 24 * 60 * MINUTE;
const RECORD_LIMIT = 128;
type CallMetrics = { firstChunkMs: number | null; replaced: number; usedFallback: boolean };

function callMetrics(records: GeneratedTurn[], earlier?: CallMetrics): CallMetrics {
  const first = records.find(row => row.metrics.firstChunkMs !== undefined);
  return {
    firstChunkMs: earlier?.firstChunkMs ?? first?.metrics.firstChunkMs ?? null,
    replaced: records.reduce((count, row) => count + row.metrics.replaced, earlier?.replaced ?? 0),
    usedFallback: !!earlier?.usedFallback || records.some(row => row.metrics.usedFallback),
  };
}

function declinedAction({ plan, declinedAt }: TurnContext) {
  const target = plan?.target;
  return target && "actionId" in target && declinedAt !== undefined ? { actionId: target.actionId, declinedAt } : undefined;
}

export class CallBrain extends DurableObject<Env> {
  #engine?: EngineInput;

  async #clear(txn: DurableObjectTransaction) {
    this.#engine = undefined;
    await txn.delete(["session", "records", "earlierMetrics"]);
    await txn.deleteAlarm();
  }

  async #session(txn: DurableObjectTransaction) {
    const session = await txn.get<StoredCall | ReviewSession>("session");
    if (!session) return;
    const now = Date.now();
    const finishBy = "context" in session ? session.context.startedAt + FINISH_WINDOW : session.finishBy;
    if (now >= finishBy || ("context" in session && session.tools && now >= session.context.expiresAt)) {
      await this.#clear(txn);
      return;
    }
    if (!("context" in session) || now < session.context.expiresAt) return session;
    this.#engine = undefined;
    const { userId, callId, context } = session;
    const records = await txn.get<GeneratedTurn[]>("records");
    const retained: ReviewSession = { userId, callId, finishBy,
      tasks: context.tasks.map(({ id, updated }) => ({ id, updated })), declined: declinedAction(context) };
    if (records) await txn.put("records", records.map(({ text, proposal, confirmed, metrics }) =>
      ({ text: proposal ? text : "", proposal, confirmed, metrics })));
    await txn.put("session", retained);
    await txn.setAlarm(finishBy);
    return retained;
  }

  async #active(txn: DurableObjectTransaction) {
    const session = await this.#session(txn);
    return session && "context" in session && !session.tools ? session : undefined;
  }

  async start(session: CallSession, tools?: ToolSession) {
    const stored: StoredCall = { userId: session.userId, callId: session.callId, context: turnContext(session), tools };
    const created = await this.ctx.storage.transaction(async txn => {
      if (await txn.get("session") || session.expiresAt <= Date.now()) return false;
      await txn.put("session", stored);
      await txn.setAlarm(session.expiresAt);
      return true;
    });
    if (created) this.#engine = session.plan?.engine;
    return created;
  }

  toolState(callId: string, request: ToolRequest) {
    return this.ctx.storage.transaction(async txn => {
      const session = await this.#session(txn);
      if (!session || !("context" in session) || !session.tools || session.callId !== callId) return;
      const { tools, context } = session;
      const elapsed = recordRequest(tools, request, Date.now() - context.startedAt);
      if (elapsed === undefined) return null;
      if (request.name !== "task_detail") await txn.put("session", session);
      return { source: tools.source, busy: tools.busy, elapsed, expiresAt: context.expiresAt };
    });
  }

  begin(messages: ChatLine[], received = Date.now()) {
    return this.ctx.storage.transaction(async txn => {
      const session = await this.#active(txn);
      if (!session) return;
      if (session.context.short && session.context.firstReplyAt === undefined && messages.some(line => line.role === "user")) {
        session.context.firstReplyAt = received;
        await txn.put("session", session);
      }
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      return { call: session.context, history: heardHistory(session.context, records, messages) };
    });
  }

  async use(name: string, args: unknown, text: string): Promise<ToolResponse> {
    const session = await this.ctx.storage.transaction(txn => this.#active(txn));
    const call = session?.context;
    if (!session || !call || (call.short && (name === "recall" || !shortRemaining(call)))) {
      return { result: { kind: "blocked", code: "forbidden" } };
    }
    const engine = this.#engine && { ...this.#engine, now: Math.max(this.#engine.now, currentPlanTime(call)) };
    const plan = call.plan && engine ? { ...call.plan, engine } : call.plan;
    const brain: CallToolState = { text, known: call.known, plan };
    const result = await runTool(name, args, {
      surface: "call", userId: session.userId, env: this.env, maxEffect: "propose", brain,
      signal: AbortSignal.timeout(name === "try_plan" ? 1500 : 400),
    });
    return { result, selection: brain.selection, trial: brain.trial };
  }

  remember(record: GeneratedTurn) {
    return this.ctx.storage.transaction(async txn => {
      const session = await this.#active(txn);
      if (!session) return false;
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      if (record.confirmed && !records.some(r => r.proposal?.id === record.confirmed)) return false;
      if (record.declined) {
        session.context.declinedAt = Date.now();
        await txn.put("session", session);
      }
      records.push(record);
      if (records.length > RECORD_LIMIT) {
        const removed = records.splice(0, records.length - RECORD_LIMIT);
        await txn.put("earlierMetrics", callMetrics(removed, await txn.get<CallMetrics>("earlierMetrics")));
      }
      await txn.put("records", records);
      return true;
    });
  }

  review(userId: string, callId: string, ids: string[], transcript: string): Promise<VerifiedNote[] | null> {
    return this.ctx.storage.transaction(async txn => {
      const session = await this.#session(txn);
      if (!session) return null;
      if (session.userId !== userId || session.callId !== callId || ("context" in session && session.tools)) return [];
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      if (ids.length && !records.some(turn => turn.proposal && ids.includes(turn.proposal.id))) return null;
      const tasks = "context" in session ? session.context.tasks : session.tasks;
      return confirmedProposals(records, ids, transcript).flatMap(({ id, effect, needsConfirmation }) => {
        const task = tasks.find(t => t.id === effect?.taskId);
        return task && effect ? [{ candidateId: id, effect, updated: task.updated, needsConfirmation }] : [];
      });
    });
  }

  async finish(userId: string, callId: string) {
    const result = await this.ctx.storage.transaction(async txn => {
      const session = await this.#session(txn);
      if (session?.userId !== userId || session.callId !== callId) return;
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      const summary = callMetrics(records, await txn.get<CallMetrics>("earlierMetrics"));
      const declined = "context" in session ? declinedAction(session.context) : session.declined;
      if (!declined) await this.#clear(txn);
      return { summary, declined };
    });
    if (result?.declined) {
      await schedulerFor(this.env, userId).notStarted(result.declined);
      await this.ctx.storage.transaction(txn => this.#clear(txn));
    }
    return result?.summary;
  }

  override async alarm() {
    await this.ctx.storage.transaction(async txn => {
      const session = await this.#session(txn);
      if (session) await txn.setAlarm("context" in session ? session.context.expiresAt : session.finishBy);
    });
  }
}
