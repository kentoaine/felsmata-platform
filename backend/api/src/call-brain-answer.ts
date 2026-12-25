import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { CONFIRM_OFFER, type GeneratedTurn, type HeardHistory, type TurnRequest } from "./call-brain-history";
import type { CallCandidate } from "./call-brain-plan";
import type { SystemTool } from "./call-brain-provider";
import { contextSources, type TurnContext } from "./call-brain-session";
import { closeShort, shortRemaining } from "./call-brain-short";
import { ACKNOWLEDGE, CHECKING, checkSentence, GOODBYE, LATER } from "./call-brain-speech";
import type { CallToolState } from "./call-brain-tools";
import type { Env } from "./env";
import { withinDeadline } from "./http";
import type { ToolResult } from "./tool-run";

export type ToolResponse = { result: ToolResult } & Pick<CallToolState, "trial" | "selection">;

export interface TurnInput {
  call: TurnContext;
  use: (name: string, args: unknown, text: string) => Promise<ToolResponse>;
  request: TurnRequest;
  history: HeardHistory;
  env: Env;
  received: number;
  signal: AbortSignal;
  send: (text: string) => void;
}

export interface ClientTool {
  name: SystemTool | "note_item";
  args: Record<string, string>;
  id?: string;
}

function dateTime(iso: string, zone: string) {
  const at = Date.parse(iso);
  const minutes = localMinuteOfDay(at, zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${localDate(at, zone)} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export class Answer {
  readonly record: GeneratedTurn = {
    text: "", metrics: { cachedTokens: 0, tools: [], checkMs: 0, replaced: 0, codes: [] },
  };
  readonly clientTools: ClientTool[] = [];
  readonly sources: string[];

  constructor(readonly input: TurnInput) {
    this.sources = [...contextSources(input.call), ...input.history.lines.map(line => line.content)];
    if (input.history.unknown) this.record.metrics.codes.push("unverified_history");
  }

  say(text: string) {
    const { send, received, signal } = this.input;
    if (signal.aborted || !text) return;
    this.record.metrics.firstChunkMs ??= Date.now() - received;
    this.record.text += text;
    send(text);
  }

  acknowledge() {
    if (!this.record.text) this.say(ACKNOWLEDGE);
  }

  get hasSpeech() {
    return !!this.record.text && this.record.text !== ACKNOWLEDGE;
  }

  sentence(value: string) {
    const started = Date.now();
    const { text, code } = checkSentence(value, this.sources);
    const { metrics } = this.record;
    metrics.checkMs += Date.now() - started;
    if (code) {
      metrics.replaced++;
      metrics.codes.push(code);
    }
    if (!this.record.text.endsWith(text)) this.say(text);
  }

  system(name: SystemTool, reason: string, id?: string, farewell = GOODBYE) {
    if (name === "end_call") this.say(farewell);
    if (this.input.request.systems.includes(name)) this.clientTools.push({ name, args: { reason }, id });
  }

  note(candidate: CallCandidate, forReview = false) {
    const { call, request } = this.input;
    const change = candidate.effect;
    const task = call.tasks.find(t => t.id === change?.taskId);
    const zone = call.timeZone;
    if (!request.canNote || !change || !task || !zone) {
      this.say("うん、方向は分かったよ。変更はまだしてないよ。");
      return;
    }
    this.say(forReview ? "アプリの『確認』に入れておくね。違ったら消してね。" : "うん、通話のあとで確認できるように残すね。");
    this.clientTools.push({ name: "note_item", args: {
      group: "plan", title: Array.from(task.title).slice(0, 40).join(""), candidateId: candidate.id,
      ...("startAt" in change ? { start: dateTime(change.startAt, zone) } : { due: dateTime(change.dueAt, zone) }),
    } });
    if (forReview) this.record.forReview = candidate.id;
    else this.record.confirmed = candidate.id;
  }

  offer(candidate: CallCandidate) {
    this.acknowledge();
    this.say(candidate.speech);
    this.say(candidate.effect && this.input.request.canNote ? CONFIRM_OFFER : "この方向はどう？");
    this.record.proposal = candidate;
  }

  async use(name: string, args: unknown, text = this.input.history.latest) {
    const { signal, use, call } = this.input;
    const { metrics } = this.record;
    const label = name === "recall" || name === "try_plan" || name === "propose" ? name : "unknown";
    const trying = label === "try_plan";
    const budget = Math.min(trying ? 1500 : 400, shortRemaining(call));
    if (!budget) {
      closeShort(this);
      return;
    }
    if (trying && !this.record.text.includes(CHECKING)) this.say(CHECKING);
    const started = Date.now();
    const brain = await withinDeadline(budget, () => use(name, args, text));
    const result = brain?.result;
    signal.throwIfAborted();
    const ms = Date.now() - started;
    metrics.tools.push({ name: label, ms });
    if (!shortRemaining(call)) {
      closeShort(this);
      return;
    }
    if (!result || ms >= budget || result.kind === "blocked" || result.kind === "fatal") {
      metrics.codes.push(!result || ms >= budget ? "timeout" : "tool_error");
      this.say(trying ? LATER : "そこは今、確かめられんかったよ。");
      return;
    }
    if (result.kind === "respond_to_model") return { code: result.code, fix: result.fix };
    if (brain.selection) {
      this.offer(brain.selection);
      return;
    }
    if (brain.trial) {
      const trial = brain.trial;
      if (trial.outcome === "unknown") this.say(LATER);
      else {
        if (trial.outcome === "short") this.say(trial.reason);
        if (trial.candidate) this.offer(trial.candidate);
        else this.say(LATER);
      }
      return;
    }
    return result.forModel;
  }
}
