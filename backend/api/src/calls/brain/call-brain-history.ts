import { agreement, asksAgain, cancellation } from "./call-brain-intent";
import type { CallCandidate } from "./call-brain-plan";
import type { ChatLine, SystemTool } from "./call-brain-provider";
import type { PreparedCall } from "./call-brain-session";
import type { SpeechViolation } from "./call-brain-speech";
import { compact } from "../../planning/placement-rule";

export interface TurnRequest {
  messages: ChatLine[];
  systems: SystemTool[];
  canNote: boolean;
}

export interface TurnMetrics {
  firstChunkMs?: number;
  firstTokenMs?: number;
  usedFallback?: true;
  cachedTokens: number;
  tools: { name: "recall" | "try_plan" | "propose" | "unknown"; ms: number }[];
  checkMs: number;
  replaced: number;
  codes: (SpeechViolation | "timeout" | "model_error" | "tool_error" | "tool_limit" | "unverified_history")[];
}
export type ShortStage = "open" | "ask" | "close";
export interface GeneratedTurn {
  text: string;
  acknowledgement?: string;
  proposal?: CallCandidate;
  confirmed?: string;
  declined?: true;
  stage?: ShortStage;
  metrics: TurnMetrics;
}

export const CONFIRM_OFFER = "この案でいい？";
export const CONFIRM_TIME = "この時間でいい？";

export function explicitYes(text: string) {
  return agreement(text) === "yes";
}

function checkOffer(offer: string, reply: string) {
  if (!asksAgain(reply)) return CONFIRM_TIME;
  const detail = offer.slice(0, -CONFIRM_OFFER.length).split("。").filter(sentence => sentence.includes("「")).at(-1);
  return detail ? detail.replace(/^.*?確かめますね\.\.\.\s*/u, "") + "。" + CONFIRM_TIME : CONFIRM_TIME;
}

function offered(turn: GeneratedTurn) {
  return turn.text.endsWith(CONFIRM_OFFER) ? turn.proposal : undefined;
}

export function heardHistory(call: Pick<PreparedCall, "opening">, records: GeneratedTurn[], messages: ChatLine[]) {
  const matches = new Map<string, GeneratedTurn>();
  const ambiguous = new Set<string>();
  let lastAcknowledgement = "";
  for (const turn of records) {
    if (turn.acknowledgement) lastAcknowledgement = turn.acknowledgement;
    const key = compact(turn.text);
    const other = matches.get(key);
    if (other && JSON.stringify(other.proposal?.effect) !== JSON.stringify(turn.proposal?.effect)) ambiguous.add(key);
    matches.set(key, turn);
  }
  const lines: ChatLine[] = [];
  const delivered: GeneratedTurn[] = [];
  let pending: { candidate: CallCandidate; offer?: string } | undefined;
  let approved: CallCandidate | undefined;
  let clarify: { candidate: CallCandidate; question: string } | undefined;
  let unresolved = false;
  let opened = false;
  let unknown = false;
  let latest = "";
  for (const line of messages) {
    approved = undefined;
    const followUp = clarify;
    clarify = undefined;
    unresolved = false;
    const value = compact(line.content);
    if (line.role === "user") {
      latest = line.content;
      if (pending) {
        const reply = agreement(value);
        if (reply === "yes") approved = pending.candidate;
        if (reply === "uncertain") {
          if (pending.offer) clarify = { candidate: pending.candidate, question: checkOffer(pending.offer, value) };
          else unresolved = true;
        }
      }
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
    const candidate = offered(record);
    if (candidate) pending = { candidate, offer: record.text };
    else if (followUp && record.text === followUp.question) pending = { candidate: followUp.candidate };
    lines.push({ role: "assistant", content: record.text });
  }
  const previous = messages.at(-2);
  const asked = previous?.role === "assistant" && compact(previous.content) === compact(delivered.at(-1)?.text ?? "")
    ? delivered.at(-1)?.text : undefined;
  return { lines, latest, delivered, approved, asked, clarification: clarify?.question, unresolved, opened, unknown, lastAcknowledgement };
}

export type HeardHistory = ReturnType<typeof heardHistory>;

export function heardOffers(transcript: string) {
  const lines = transcript.split("\n").map(compact).filter(Boolean);
  const heard = new Map<string, { order: number; needsConfirmation?: true }>();
  let latest: string | undefined;
  let agreedAt = -1;
  for (const [order, line] of lines.entries()) {
    if (line.startsWith("本人:") && latest && order > agreedAt) {
      const revoke = cancellation(line.slice(3), !!lines[order - 1]?.startsWith("本人:"));
      if (revoke === "yes") {
        heard.delete(latest);
        latest = undefined;
      } else if (revoke === "uncertain") {
        const entry = heard.get(latest);
        if (entry) entry.needsConfirmation = true;
      }
    }
    if (!line.startsWith("キャラクター:") || !line.endsWith(compact(CONFIRM_OFFER))) continue;
    const text = line.slice("キャラクター:".length);
    const next = lines[order + 1];
    latest = undefined;
    if (!next?.startsWith("本人:")) continue;
    const reply = next.slice(3);
    let response = agreement(reply);
    let answered = order + 1;
    if (response === "uncertain") {
      const check = compact("キャラクター:" + checkOffer(text, reply));
      const answer = lines[order + 3];
      if (lines[order + 2] === check && answer?.startsWith("本人:")) {
        response = agreement(answer.slice(3));
        answered = order + 3;
      }
    }
    if (response === "yes") {
      heard.set(text, { order });
      latest = text;
      agreedAt = answered;
    }
  }
  return heard;
}

export function confirmedProposals(records: GeneratedTurn[], ids: readonly string[], transcript: string) {
  const confirmed = new Set(records.flatMap(r => r.confirmed ?? []));
  const heard = heardOffers(transcript);
  const candidates = new Map<string, { order: number; candidate: CallCandidate & { needsConfirmation?: true } }>();
  for (const record of records) {
    const candidate = offered(record);
    if (!candidate?.effect || (ids.length && !ids.includes(candidate.id))) continue;
    const reply = heard.get(compact(record.text));
    if (!reply || !confirmed.has(candidate.id)) continue;
    const { needsConfirmation, order: lastOffer } = reply;
    if (lastOffer > (candidates.get(candidate.effect.taskId)?.order ?? -1)) {
      candidates.set(candidate.effect.taskId, { order: lastOffer,
        candidate: needsConfirmation ? { ...candidate, needsConfirmation } : candidate });
    }
  }
  return [...candidates.values()].map(({ candidate }) => candidate);
}
