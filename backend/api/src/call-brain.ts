import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { ToolResponse } from "./call-brain-answer";
import { confirmedProposals, heardHistory, type GeneratedTurn } from "./call-brain-history";
import type { CheckedEffect } from "./call-brain-plan";
import { providerConfig, type ChatLine } from "./call-brain-provider";
import { turnContext, type CallSession, type PreparedCall } from "./call-brain-session";
import type { CallToolState } from "./call-brain-tools";
import { randomConnectorCode } from "./connector";
import type { Env } from "./env";
import { withinDeadline } from "./http";
import { runTool } from "./tool-run";

export const callBrainToken = z.string().regex(/^[0-9a-f]{64}$/u);
export interface VerifiedNote {
  candidateId: string;
  effect: CheckedEffect;
  updated?: string;
}

export function sharedSecret(env: Env) {
  const secret = env.CALL_BRAIN_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : undefined;
}

export function callAgent(env: Env, supported: boolean, short: boolean, consent: boolean) {
  const current = { agent: env.ELEVENLABS_AGENT_ID, custom: false };
  if (!supported) return current;
  const summary = env.ELEVENLABS_SUMMARY_AGENT_ID?.trim();
  const agent = (short ? env.ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID : env.ELEVENLABS_CALL_BRAIN_AGENT_ID)?.trim();
  if (agent && agent !== current.agent && agent !== summary && consent && env.CALL_BRAIN && sharedSecret(env) && providerConfig(env)) {
    return { agent, custom: true };
  }
  return summary ? { agent: summary, custom: false } : current;
}

export function brainFor(env: Env, token: string) {
  return env.CALL_BRAIN?.get(env.CALL_BRAIN.idFromName(token));
}

export async function startBrain(env: Env, userId: string, callId: string, prepared: PreparedCall) {
  const token = randomConnectorCode();
  const brain = brainFor(env, token);
  if (!brain) return;
  const startedAt = Date.now();
  const expiresAt = startedAt + (prepared.short ? 180_000 : 900_000);
  const started = await withinDeadline(1800, () => brain.start({ ...prepared, userId, callId, startedAt, expiresAt }));
  return started ? token : undefined;
}

async function clear(txn: DurableObjectTransaction) {
  await txn.delete(["session", "records"]);
  await txn.deleteAlarm();
}

async function active(txn: DurableObjectTransaction) {
  const session = await txn.get<CallSession>("session");
  if (!session || session.expiresAt > Date.now()) return session;
  await clear(txn);
}

export class CallBrain extends DurableObject<Env> {
  start(session: CallSession) {
    return this.ctx.storage.transaction(async txn => {
      if (await txn.get("session") || session.expiresAt <= Date.now()) return false;
      await txn.put("session", session);
      await txn.setAlarm(session.expiresAt);
      return true;
    });
  }

  begin(messages: ChatLine[]) {
    return this.ctx.storage.transaction(async txn => {
      const session = await active(txn);
      if (!session) return;
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      return { call: turnContext(session), history: heardHistory(session, records, messages) };
    });
  }

  async use(name: string, args: unknown, text: string): Promise<ToolResponse> {
    const session = await this.ctx.storage.transaction(active);
    if (!session || (session.short && (name === "recall" || Date.now() - session.startedAt >= 30_000))) {
      return { result: { kind: "blocked", code: "forbidden" } };
    }
    const brain: CallToolState = { text, known: session.known, plan: session.plan };
    const result = await runTool(name, args, {
      surface: "call", userId: session.userId, env: this.env, maxEffect: "propose", brain,
      signal: AbortSignal.timeout(name === "try_plan" ? 1500 : 400),
    });
    return { result, selection: brain.selection, trial: brain.trial };
  }

  remember(record: GeneratedTurn) {
    return this.ctx.storage.transaction(async txn => {
      const session = await active(txn);
      if (!session) return false;
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      if (record.confirmed && !records.some(r => r.proposal?.id === record.confirmed)) return false;
      await txn.put("records", [...records.slice(-127), record]);
      return true;
    });
  }

  review(userId: string, callId: string, ids: string[], transcript: string): Promise<VerifiedNote[]> {
    return this.ctx.storage.transaction(async txn => {
      const session = await active(txn);
      if (session?.userId !== userId || session.callId !== callId) return [];
      const records = await txn.get<GeneratedTurn[]>("records") ?? [];
      return confirmedProposals(records, ids, transcript).flatMap(({ id, effect }) => {
        const task = session.tasks.find(t => t.id === effect?.taskId);
        return task && effect ? [{ candidateId: id, effect, updated: task.updated }] : [];
      });
    });
  }

  finish(userId: string, callId: string) {
    return this.ctx.storage.transaction(async txn => {
      const session = await active(txn);
      if (session?.userId === userId && session.callId === callId) await clear(txn);
    });
  }

  override async alarm() {
    await this.ctx.storage.transaction(async txn => {
      const session = await active(txn);
      if (session) await txn.setAlarm(session.expiresAt);
    });
  }
}
