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
  forReview?: string;
  stage?: ShortStage;
  metrics: TurnMetrics;
}

export const CONFIRM_OFFER = "この案でいい？";

export function explicitYes(text: string) {
  const value = compact(text).replace(/[。!]+$/u, "");
  if (/^(?:はい|うん)(?:[、,。!]?(?:大丈夫です|いいです))?$/u.test(value)) return true;
  const reply = value.replace(/^(?:はい|うん)[、,。!]?/u, "");
  return /^(?:そうして|そうする|それにする|了承します|賛成|了解(?:です)?|ok|オッケー|(?:(?:それ|その案)で)?(?:いいよ|ええよ|お願い(?:します)?)|(?:それ|その案)でいい(?:です)?)$/iu.test(reply);
}

function replyToOffer(text: string) {
  if (explicitYes(text)) return "yes";
  const value = compact(text).replace(/[。!.]+$/u, "");
  if (/^(?:う[ー〜ぅ]+ん|ええ|それで|そうかも|そうかな|どうかな|たぶん|多分|迷う|(?:よく)?[分わ]からない|(?:はい|うん|いいよ|お願い)\?+)$/u.test(value)) return "uncertain";
}

function offered(turn: GeneratedTurn) {
  return turn.text.endsWith(CONFIRM_OFFER) ? turn.proposal : undefined;
}

export function revoked(text: string) {
  const value = compact(text).replace(/[、,。!]/gu, "");
  return /取り消|取消|撤回|キャンセル|やめて|待って|^(?:いいえ|ううん|違う|ちがう|保留)|(?:やっぱり?|今の|それ|さっきの|その案)(?:は)?(?:やめ|なし|無し|変更|違|無理|保留|やだ|やらな|しない)/u.test(value);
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
  let pending: CallCandidate | undefined;
  let approved: CallCandidate | undefined;
  let uncertain: CallCandidate | undefined;
  let opened = false;
  let unknown = false;
  let latest = "";
  for (const line of messages) {
    approved = undefined;
    uncertain = undefined;
    const value = compact(line.content);
    if (line.role === "user") {
      latest = line.content;
      if (pending) {
        const reply = replyToOffer(value);
        if (reply === "yes") approved = pending;
        if (reply === "uncertain") uncertain = pending;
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
    pending = offered(record);
    lines.push({ role: "assistant", content: record.text });
  }
  return { lines, latest, delivered, approved, uncertain, opened, unknown, lastAcknowledgement };
}

export type HeardHistory = ReturnType<typeof heardHistory>;

export function heardOffers(transcript: string) {
  const lines = transcript.split("\n").map(compact).filter(Boolean);
  const withdrawn = lines.map(line => line.startsWith("本人:") && revoked(line.slice(3))).lastIndexOf(true);
  const heard = new Map<string, { order: number; response: ReturnType<typeof replyToOffer> }>();
  for (let order = withdrawn + 1; order < lines.length; order++) {
    const line = lines[order];
    if (!line?.startsWith("キャラクター:") || !line.endsWith(compact(CONFIRM_OFFER))) continue;
    const next = lines[order + 1];
    const response = next?.startsWith("本人:") ? replyToOffer(next.slice(3)) : undefined;
    heard.set(line.slice("キャラクター:".length), { order, response });
  }
  return heard;
}

export function confirmedProposals(records: GeneratedTurn[], ids: readonly string[], transcript: string) {
  const confirmed = new Set(records.flatMap(r => r.confirmed ?? []));
  const forReview = new Set(records.flatMap(r => r.forReview ?? []));
  const heard = heardOffers(transcript);
  const candidates = new Map<string, { order: number; candidate: CallCandidate & { needsConfirmation?: true } }>();
  for (const record of records) {
    const candidate = offered(record);
    if (!candidate?.effect || !ids.includes(candidate.id)) continue;
    const reply = heard.get(compact(record.text));
    if (!reply?.response) continue;
    const { response, order: lastOffer } = reply;
    if (!(response === "yes" ? confirmed : forReview).has(candidate.id)) continue;
    if (lastOffer > (candidates.get(candidate.effect.taskId)?.order ?? -1)) {
      candidates.set(candidate.effect.taskId, { order: lastOffer,
        candidate: response === "yes" ? candidate : { ...candidate, needsConfirmation: true } });
    }
  }
  return [...candidates.values()].map(({ candidate }) => candidate);
}
