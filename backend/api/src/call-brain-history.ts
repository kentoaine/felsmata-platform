import type { CallCandidate } from "./call-brain-plan";
import type { ChatLine, SystemTool } from "./call-brain-provider";
import type { PreparedCall } from "./call-brain-session";
import type { SpeechViolation } from "./call-brain-speech";
import { compact } from "./placement-rule";

export interface TurnRequest {
  messages: ChatLine[];
  systems: SystemTool[];
  canNote: boolean;
}

export interface TurnMetrics {
  firstChunkMs?: number;
  firstTokenMs?: number;
  cachedTokens: number;
  tools: { name: "recall" | "try_plan" | "propose" | "unknown"; ms: number }[];
  checkMs: number;
  replaced: number;
  codes: (SpeechViolation | "timeout" | "model_error" | "tool_error" | "tool_limit" | "unverified_history")[];
}
export type ShortStage = "open" | "ask" | "close";
export interface GeneratedTurn {
  text: string;
  proposal?: CallCandidate;
  confirmed?: string;
  stage?: ShortStage;
  metrics: TurnMetrics;
}

export function explicitYes(text: string) {
  const value = compact(text).replace(/[。!]+$/u, "");
  if (/^はい(?:[、,。!]?お願い(?:します)?)?$/u.test(value)) return true;
  return /^(?:(?:はい|うん)[、,。!]?)?(?:そうして|それにする|了承します|賛成|(?:それ|その案)で(?:いい(?:よ|です)?|お願い(?:します)?))$/u.test(value);
}

export function revoked(text: string) {
  const value = compact(text).replace(/[、,。!]/gu, "");
  return /取り消|取消|撤回|キャンセル|やめて|待って|^(?:いいえ|ううん|違う|ちがう|保留)|(?:やっぱり?|今の|それ|さっきの|その案)(?:は)?(?:やめ|なし|無し|変更|違|無理|保留|やだ|やらな|しない)/u.test(value);
}

export function heardHistory(call: Pick<PreparedCall, "opening">, records: GeneratedTurn[], messages: ChatLine[]) {
  const matches = new Map<string, GeneratedTurn>();
  const ambiguous = new Set<string>();
  for (const turn of records) {
    const key = compact(turn.text);
    const other = matches.get(key);
    if (other && JSON.stringify(other.proposal?.effect) !== JSON.stringify(turn.proposal?.effect)) ambiguous.add(key);
    matches.set(key, turn);
  }
  const lines: ChatLine[] = [];
  const delivered: GeneratedTurn[] = [];
  let pending: CallCandidate | undefined;
  let approved: CallCandidate | undefined;
  let opened = false;
  let unknown = false;
  let latest = "";
  for (const line of messages) {
    approved = undefined;
    const value = compact(line.content);
    if (line.role === "user") {
      latest = line.content;
      if (pending && explicitYes(value)) approved = pending;
      pending = undefined;
      lines.push(line);
      continue;
    }
    latest = "";
    pending = undefined;
    if (value === compact(call.opening)) {
      opened = true;
      lines.push({ role: "assistant", content: call.opening });
      continue;
    }
    const record = matches.get(value);
    if (!value || !record || ambiguous.has(value)) {
      unknown = true;
      continue;
    }
    delivered.push(record);
    pending = record.proposal;
    lines.push({ role: "assistant", content: record.text });
  }
  return { lines, latest, delivered, approved, opened, unknown };
}

export type HeardHistory = ReturnType<typeof heardHistory>;

export function confirmedProposals(records: GeneratedTurn[], ids: readonly string[], transcript: string) {
  const confirmed = new Set(records.flatMap(r => r.confirmed ?? []));
  const lines = transcript.split("\n").map(compact).filter(Boolean);
  const lastWithdrawal = lines.map(line => line.startsWith("本人:") && revoked(line.slice(3))).lastIndexOf(true);
  const candidates = new Map<string, { order: number; candidate: CallCandidate }>();
  for (const record of records) {
    const candidate = record.proposal;
    if (!candidate?.effect || !confirmed.has(candidate.id) || !ids.includes(candidate.id)) continue;
    const lastOffer = lines.lastIndexOf("キャラクター:" + compact(record.text));
    if (lastOffer <= lastWithdrawal) continue;
    const reply = lines[lastOffer + 1];
    if (!reply?.startsWith("本人:") || !explicitYes(reply.slice(3))) continue;
    if (lastOffer > (candidates.get(candidate.effect.taskId)?.order ?? -1)) {
      candidates.set(candidate.effect.taskId, { order: lastOffer, candidate });
    }
  }
  return [...candidates.values()].map(({ candidate }) => candidate);
}
